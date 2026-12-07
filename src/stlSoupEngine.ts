import {
  Clipper,
  FillRule,
  Path64,
  Paths64,
  Point64,
} from 'clipper2-js';
import type {
  CanonicalProjectionAxis,
  LaserPreset,
  ProjectionAxis,
  ProjectionMode,
  StlBinaryInput,
  StlToSvgOptions,
  StlToSvgResult,
  Vec2,
} from './types.js';
import {
  getAxisViewDir,
  normalizeProjectionAxis,
  projectPoint2D,
} from './axes.js';
import {
  cleanRing,
  rdpOpen,
  signedArea,
  simplifyClosedLoop,
} from './geometry.js';
import { extractFeatureEdges } from './hlr.js';
import { extractHighPolyRasterSilhouette } from './rasterSilhouette.js';
import { parseStlToPositions } from './stlParser.js';

const PROJ_CLIPPER_SCALE = 1000;
export const DEFAULT_HIGH_POLY_THRESHOLD = 200_000;

interface SliceSegment {
  p1: Vec2;
  p2: Vec2;
}

function chooseNonCoplanarZ(
  positions: Float32Array,
  zMin: number,
  zMax: number,
  slicePercent: number
): number {
  const height = Math.max(1e-4, zMax - zMin);
  const clampedPct = Math.max(0.2, Math.min(99.8, slicePercent));
  let z0 = zMin + (clampedPct / 100) * height;

  let nearCount = 0;
  for (let i = 2; i < positions.length; i += 3) {
    if (Math.abs(positions[i] - z0) < 0.0006) {
      nearCount++;
      if (nearCount >= 6) break;
    }
  }
  if (nearCount >= 6) {
    const nudge = Math.min(0.003, height * 0.0005);
    z0 = z0 + nudge < zMax - 0.002 ? z0 + nudge : z0 - nudge;
  }
  return z0;
}

/**
 * Slices a triangle soup with the horizontal plane `Z = zMm`, returning CCW outer loops,
 * CW interior holes, and any open chains from non-watertight shells.
 */
export function extractZSliceLoops(
  positions: Float32Array,
  zMm: number,
  simplifyToleranceMm = 0.03
): { closedLoops: Vec2[][]; openPaths: Vec2[][] } {
  const triCount = Math.floor(positions.length / 9);
  const segments: SliceSegment[] = [];

  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    const ax = positions[b];
    const ay = positions[b + 1];
    const az = positions[b + 2];
    const bx = positions[b + 3];
    const by = positions[b + 4];
    const bz = positions[b + 5];
    const cx = positions[b + 6];
    const cy = positions[b + 7];
    const cz = positions[b + 8];

    const aAbove = az > zMm;
    const bAbove = bz > zMm;
    const cAbove = cz > zMm;
    if (aAbove === bAbove && bAbove === cAbove) continue;

    const crossings: Vec2[] = [];
    const testEdge = (
      x1: number,
      y1: number,
      z1: number,
      ab1: boolean,
      x2: number,
      y2: number,
      z2: number,
      ab2: boolean
    ) => {
      if (ab1 === ab2) return;
      const denom = z2 - z1;
      if (Math.abs(denom) < 1e-12) return;
      const frac = (zMm - z1) / denom;
      crossings.push([x1 + frac * (x2 - x1), y1 + frac * (y2 - y1)]);
    };

    testEdge(ax, ay, az, aAbove, bx, by, bz, bAbove);
    testEdge(bx, by, bz, bAbove, cx, cy, cz, cAbove);
    testEdge(cx, cy, cz, cAbove, ax, ay, az, aAbove);
    if (crossings.length !== 2) continue;

    let [p1, p2] = crossings;
    if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) < 1e-6) continue;

    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;

    const rx = p2[1] - p1[1];
    const ry = -(p2[0] - p1[0]);
    if (rx * nx + ry * ny < 0) {
      const tmp = p1;
      p1 = p2;
      p2 = tmp;
    }

    segments.push({ p1, p2 });
  }

  if (segments.length === 0) {
    return { closedLoops: [], openPaths: [] };
  }

  const WELD_SCALE = 500;
  const ptKey = (p: Vec2) =>
    `${Math.round(p[0] * WELD_SCALE) || 0},${Math.round(p[1] * WELD_SCALE) || 0}`;

  const outgoing = new Map<string, number[]>();
  const undirected = new Map<string, number[]>();
  const segStartKeys: string[] = new Array(segments.length);
  const segEndKeys: string[] = new Array(segments.length);

  for (let i = 0; i < segments.length; i++) {
    const sk = ptKey(segments[i].p1);
    const ek = ptKey(segments[i].p2);
    segStartKeys[i] = sk;
    segEndKeys[i] = ek;

    let outArr = outgoing.get(sk);
    if (!outArr) {
      outArr = [];
      outgoing.set(sk, outArr);
    }
    outArr.push(i);

    let u1 = undirected.get(sk);
    if (!u1) {
      u1 = [];
      undirected.set(sk, u1);
    }
    u1.push(i);

    let u2 = undirected.get(ek);
    if (!u2) {
      u2 = [];
      undirected.set(ek, u2);
    }
    u2.push(i);
  }

  const used = new Uint8Array(segments.length);
  const closedLoops: Vec2[][] = [];
  const rawOpenChains: Vec2[][] = [];

  for (let startIdx = 0; startIdx < segments.length; startIdx++) {
    if (used[startIdx]) continue;
    used[startIdx] = 1;

    const chain: Vec2[] = [segments[startIdx].p1, segments[startIdx].p2];
    const startKey = segStartKeys[startIdx];
    let currKey = segEndKeys[startIdx];
    let closed = false;

    while (true) {
      if (currKey === startKey && chain.length >= 3) {
        chain.pop();
        closed = true;
        break;
      }

      let nextSeg = -1;
      let reversed = false;
      const outCandidates = outgoing.get(currKey);
      if (outCandidates) {
        for (let k = 0; k < outCandidates.length; k++) {
          if (!used[outCandidates[k]]) {
            nextSeg = outCandidates[k];
            break;
          }
        }
      }

      if (nextSeg === -1) {
        const anyCandidates = undirected.get(currKey);
        if (anyCandidates) {
          for (let k = 0; k < anyCandidates.length; k++) {
            const idx = anyCandidates[k];
            if (!used[idx]) {
              nextSeg = idx;
              reversed = segEndKeys[idx] === currKey;
              break;
            }
          }
        }
      }

      if (nextSeg === -1) break;
      used[nextSeg] = 1;
      if (reversed) {
        chain.push(segments[nextSeg].p1);
        currKey = segStartKeys[nextSeg];
      } else {
        chain.push(segments[nextSeg].p2);
        currKey = segEndKeys[nextSeg];
      }
    }

    if (closed && chain.length >= 3) {
      closedLoops.push(chain);
    } else if (chain.length >= 2) {
      const first = chain[0];
      const last = chain[chain.length - 1];
      if (chain.length >= 4 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.05) {
        chain.pop();
        closedLoops.push(chain);
      } else {
        rawOpenChains.push(chain);
      }
    }
  }

  const openPaths: Vec2[][] = [];
  const chainUsed = new Uint8Array(rawOpenChains.length);
  for (let i = 0; i < rawOpenChains.length; i++) {
    if (chainUsed[i]) continue;
    chainUsed[i] = 1;
    let cur = [...rawOpenChains[i]];
    let progressed = true;
    while (progressed) {
      progressed = false;
      const tail = cur[cur.length - 1];
      const head = cur[0];
      if (cur.length >= 4 && Math.hypot(tail[0] - head[0], tail[1] - head[1]) < 0.05) {
        cur.pop();
        closedLoops.push(cur);
        cur = [];
        break;
      }
      let bestJ = -1;
      let bestDist = 0.05;
      let bestReverse = false;
      for (let j = 0; j < rawOpenChains.length; j++) {
        if (chainUsed[j]) continue;
        const other = rawOpenChains[j];
        const dStart = Math.hypot(tail[0] - other[0][0], tail[1] - other[0][1]);
        if (dStart < bestDist) {
          bestDist = dStart;
          bestJ = j;
          bestReverse = false;
        }
        const dEnd = Math.hypot(
          tail[0] - other[other.length - 1][0],
          tail[1] - other[other.length - 1][1]
        );
        if (dEnd < bestDist) {
          bestDist = dEnd;
          bestJ = j;
          bestReverse = true;
        }
      }
      if (bestJ !== -1) {
        chainUsed[bestJ] = 1;
        const other = bestReverse ? [...rawOpenChains[bestJ]].reverse() : rawOpenChains[bestJ];
        cur.push(...other.slice(1));
        progressed = true;
      }
    }
    if (cur.length >= 2) openPaths.push(cur);
  }

  const simplifiedClosed = closedLoops
    .map((loop) => simplifyClosedLoop(loop, simplifyToleranceMm))
    .filter((loop) => loop.length >= 3);

  const simplifiedOpen = openPaths.map((p) =>
    simplifyToleranceMm > 0.0005 ? rdpOpen(p, simplifyToleranceMm * simplifyToleranceMm) : p
  );

  return { closedLoops: simplifiedClosed, openPaths: simplifiedOpen };
}

/**
 * Samples 8 candidate Z heights across `[12%..85%]` to suggest the richest cross-section slice height
 * (maximizing contour count and cross-sectional footprint).
 */
export function suggestBestSlicePercent(
  positions: Float32Array,
  zMin?: number,
  zMax?: number
): number {
  let lo = zMin ?? Infinity;
  let hi = zMax ?? -Infinity;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = Infinity;
    hi = -Infinity;
    for (let i = 2; i < positions.length; i += 3) {
      const z = positions[i];
      if (z < lo) lo = z;
      if (z > hi) hi = z;
    }
  }
  const height = hi - lo;
  if (!Number.isFinite(height) || height <= 1e-4) return 50;

  const candidates = [12, 20, 30, 42, 50, 62, 74, 85];
  let bestPct = 20;
  let bestScore = -1;

  for (const pct of candidates) {
    const z0 = chooseNonCoplanarZ(positions, lo, hi, pct);
    const { closedLoops } = extractZSliceLoops(positions, z0, 0.05);
    if (closedLoops.length === 0) continue;
    let totalArea = 0;
    for (const l of closedLoops) totalArea += Math.abs(signedArea(l));
    const score = Math.sqrt(Math.max(0.01, totalArea)) * (1 + closedLoops.length * 0.35);
    if (score > bestScore) {
      bestScore = score;
      bestPct = pct;
    }
  }

  return bestPct;
}

/**
 * Extracts exact 1:1 mm closed outer+hole silhouette contours via Green's theorem boundary reduction
 * (canceling internal shared edges among front-facing triangles in O(T), decomposing the Eulerian
 * rim graph with Hierholzer's algorithm) followed by exact Clipper2 Positive boolean union.
 * Returns CCW outer rings (`signedArea > 0`) and CW interior hole rings (`signedArea < 0`).
 */
export function extractExactSilhouette(
  positions: Float32Array,
  axis: ProjectionAxis = '+z',
  onlyFrontFacing = true,
  simplifyToleranceMm = 0.03
): Vec2[][] {
  const triCount = Math.floor(positions.length / 9);
  if (triCount === 0) return [];

  const canonicalAxis = normalizeProjectionAxis(axis);
  const [vx, vy, vz] = getAxisViewDir(canonicalAxis);

  // 1. Weld 3D vertices and cancel opposite directed edges between projected triangles.
  //    By Green's theorem, canceling shared interior edges preserves the exact 2D winding
  //    number at every point while collapsing thousands of coplanar triangles into crisp boundary loops.
  const vertMap = new Map<string, number>();
  const vert2D: Array<[number, number]> = [];

  const getV = (x: number, y: number, z: number): number => {
    const k = `${Math.round(x * 2000) || 0},${Math.round(y * 2000) || 0},${Math.round(z * 2000) || 0}`;
    let id = vertMap.get(k);
    if (id === undefined) {
      id = vert2D.length;
      vertMap.set(k, id);
      const [u, v] = projectPoint2D(x, y, z, canonicalAxis);
      vert2D.push([
        Math.round(u * PROJ_CLIPPER_SCALE),
        Math.round(v * PROJ_CLIPPER_SCALE),
      ]);
    }
    return id;
  };

  // Undirected edge key "lo_hi" -> net directed multiplicity (>0: lo->hi, <0: hi->lo)
  const edgeNet = new Map<string, number>();
  const addDirEdge = (a: number, b: number) => {
    if (a === b) return;
    if (a < b) {
      const k = `${a}_${b}`;
      edgeNet.set(k, (edgeNet.get(k) ?? 0) + 1);
    } else {
      const k = `${b}_${a}`;
      edgeNet.set(k, (edgeNet.get(k) ?? 0) - 1);
    }
  };

  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    const ax = positions[b];
    const ay = positions[b + 1];
    const az = positions[b + 2];
    const bx = positions[b + 3];
    const by = positions[b + 4];
    const bz = positions[b + 5];
    const cx = positions[b + 6];
    const cy = positions[b + 7];
    const cz = positions[b + 8];

    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-10) continue;

    const dotView = (nx * vx + ny * vy + nz * vz) / nLen;
    if (onlyFrontFacing) {
      if (dotView <= 1e-4) continue;
    } else {
      if (Math.abs(dotView) <= 1e-4) continue;
    }

    const v0 = getV(ax, ay, az);
    const v1 = getV(bx, by, bz);
    const v2 = getV(cx, cy, cz);
    if (v0 === v1 || v1 === v2 || v2 === v0) continue;

    // Because u × v === viewDir, dotView > 0 guarantees positive CCW 2D triangle area.
    // For back-facing triangles when onlyFrontFacing === false, reverse orientation so 2D area is CCW.
    if (dotView > 0) {
      addDirEdge(v0, v1);
      addDirEdge(v1, v2);
      addDirEdge(v2, v0);
    } else {
      addDirEdge(v0, v2);
      addDirEdge(v2, v1);
      addDirEdge(v1, v0);
    }
  }

  // 2. Build balanced directed adjacency list (inDegree === outDegree at every vertex)
  const adj = new Map<number, number[]>();
  for (const [k, net] of edgeNet.entries()) {
    if (net === 0) continue;
    const sep = k.indexOf('_');
    const lo = Number(k.slice(0, sep));
    const hi = Number(k.slice(sep + 1));
    const from = net > 0 ? lo : hi;
    const to = net > 0 ? hi : lo;
    const mult = Math.abs(net);
    let list = adj.get(from);
    if (!list) {
      list = [];
      adj.set(from, list);
    }
    for (let m = 0; m < mult; m++) {
      list.push(to);
    }
  }

  // 3. Elementary simple-cycle peeling (O(E)): decomposes the balanced Eulerian boundary graph
  //    into simple cycles with zero repeated vertices (avoiding self-touching figure-8 loops).
  const boundaryCycles: Path64[] = [];
  const emitCycle = (cycle: number[]) => {
    if (cycle.length < 3) return;
    const p64 = new Path64();
    for (let i = 0; i < cycle.length; i++) {
      const pt = vert2D[cycle[i]];
      p64.push(new Point64(pt[0], pt[1]));
    }
    if (Math.abs(Clipper.area(p64)) > 10) {
      boundaryCycles.push(p64);
    }
  };

  for (const [startV, startList] of adj.entries()) {
    while (startList.length > 0) {
      const stack: number[] = [startV];
      const posInStack = new Map<number, number>([[startV, 0]]);
      while (stack.length > 0) {
        const u = stack[stack.length - 1];
        const out = adj.get(u);
        if (!out || out.length === 0) {
          posInStack.delete(u);
          stack.pop();
          continue;
        }
        const next = out.pop()!;
        const prevIdx = posInStack.get(next);
        if (prevIdx !== undefined) {
          const cycle = stack.slice(prevIdx);
          for (let k = stack.length - 1; k > prevIdx; k--) {
            posInStack.delete(stack[k]);
          }
          stack.length = prevIdx + 1;
          emitCycle(cycle);
        } else {
          posInStack.set(next, stack.length);
          stack.push(next);
        }
      }
    }
  }

  if (boundaryCycles.length === 0) return [];

  // 4. Exact Clipper2 Positive boolean union resolves all overlapping projected sheets & holes
  const filterClean = (paths: Paths64): Paths64 => {
    const out = new Paths64();
    for (const p of paths) {
      if (p.length >= 3 && Math.abs(Clipper.area(p)) > 10) out.push(p);
    }
    return out;
  };

  let finalPaths: Paths64;
  if (boundaryCycles.length <= 250) {
    const all = new Paths64();
    for (const p of boundaryCycles) all.push(p);
    finalPaths = filterClean(Clipper.Union(all, undefined, FillRule.Positive));
  } else {
    const CHUNK_SIZE = 200;
    let currentLevel: Paths64[] = [];
    for (let i = 0; i < boundaryCycles.length; i += CHUNK_SIZE) {
      const chunk = new Paths64();
      const end = Math.min(i + CHUNK_SIZE, boundaryCycles.length);
      for (let j = i; j < end; j++) chunk.push(boundaryCycles[j]);
      const merged = filterClean(
        Clipper.simplifyPaths(Clipper.Union(chunk, undefined, FillRule.Positive), 1)
      );
      if (merged.length > 0) currentLevel.push(merged);
    }

    while (currentLevel.length > 1) {
      const nextLevel: Paths64[] = [];
      for (let i = 0; i < currentLevel.length; i += 2) {
        if (i + 1 < currentLevel.length) {
          const combined = new Paths64();
          for (const p of currentLevel[i]) combined.push(p);
          for (const p of currentLevel[i + 1]) combined.push(p);
          let merged = filterClean(
            Clipper.simplifyPaths(Clipper.Union(combined, undefined, FillRule.Positive), 1)
          );
          if (merged.length === 0) {
            const retry = new Paths64();
            for (const p of Clipper.simplifyPaths(currentLevel[i], 3)) retry.push(p);
            for (const p of Clipper.simplifyPaths(currentLevel[i + 1], 3)) retry.push(p);
            merged = filterClean(Clipper.Union(retry, undefined, FillRule.Positive));
          }
          if (merged.length > 0) nextLevel.push(merged);
        } else {
          nextLevel.push(currentLevel[i]);
        }
      }
      currentLevel = nextLevel;
    }
    finalPaths = currentLevel[0] ?? new Paths64();
  }

  const closedLoops: Vec2[][] = [];
  for (const p of finalPaths) {
    if (p.length < 3) continue;
    const pts: Vec2[] = p.map((pt) => [
      pt.x / PROJ_CLIPPER_SCALE,
      pt.y / PROJ_CLIPPER_SCALE,
    ]);
    const isHole = signedArea(pts) < 0;
    const cleaned = cleanRing(pts, !isHole);
    if (cleaned.length >= 3) {
      const simplified = simplifyClosedLoop(cleaned, simplifyToleranceMm);
      if (simplified.length >= 3) closedLoops.push(simplified);
    }
  }

  return closedLoops;
}

// ---------- SVG Formatting & Laser/Blueprint Presets ----------

function fmt(n: number): string {
  const rounded = Math.round(n * 1000) / 1000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function loopToSvgPathD(
  pts: Vec2[],
  transform: (p: Vec2) => Vec2,
  closed: boolean,
  smooth: boolean
): string {
  if (pts.length < 2) return '';
  const tPts = pts.map(transform);
  const n = tPts.length;

  if (!smooth || n < 4) {
    let d = `M${fmt(tPts[0][0])} ${fmt(tPts[0][1])}`;
    for (let i = 1; i < n; i++) {
      d += `L${fmt(tPts[i][0])} ${fmt(tPts[i][1])}`;
    }
    if (closed) d += 'Z';
    return d;
  }

  const isCorner = (idx: number): boolean => {
    if (!closed && (idx === 0 || idx === n - 1)) return true;
    const pPrev = tPts[(idx - 1 + n) % n];
    const pCurr = tPts[idx];
    const pNext = tPts[(idx + 1) % n];
    const ux = pCurr[0] - pPrev[0];
    const uy = pCurr[1] - pPrev[1];
    const vx = pNext[0] - pCurr[0];
    const vy = pNext[1] - pCurr[1];
    const lu = Math.hypot(ux, uy);
    const lv = Math.hypot(vx, vy);
    if (lu < 1e-5 || lv < 1e-5) return true;
    if (lu > 6 && lv > 6) {
      const cosA = (ux * vx + uy * vy) / (lu * lv);
      if (cosA < 0.996) return true;
    }
    const cosAngle = (ux * vx + uy * vy) / (lu * lv);
    return cosAngle < Math.cos((38 * Math.PI) / 180);
  };

  const corners = new Uint8Array(n);
  for (let i = 0; i < n; i++) corners[i] = isCorner(i) ? 1 : 0;

  let d = `M${fmt(tPts[0][0])} ${fmt(tPts[0][1])}`;
  const segCount = closed ? n : n - 1;

  for (let i = 0; i < segCount; i++) {
    const i1 = i;
    const i2 = (i + 1) % n;
    const p1 = tPts[i1];
    const p2 = tPts[i2];

    if (corners[i1] && corners[i2]) {
      d += `L${fmt(p2[0])} ${fmt(p2[1])}`;
      continue;
    }

    const p0 = corners[i1] ? p1 : tPts[(i1 - 1 + n) % n];
    const p3 = corners[i2] ? p2 : tPts[(i2 + 1) % n];

    const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
    const cp1y = p1[1] + (p2[1] - p0[1]) / 6;
    const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
    const cp2y = p2[1] - (p3[1] - p1[1]) / 6;

    d += `C${fmt(cp1x)} ${fmt(cp1y)} ${fmt(cp2x)} ${fmt(cp2y)} ${fmt(p2[0])} ${fmt(p2[1])}`;
  }

  if (closed) d += 'Z';
  return d;
}

function getPresetStyling(
  preset: LaserPreset,
  strokeW: number
): {
  cutFill: string;
  cutFillOpacity: string;
  cutStroke: string;
  cutStrokeW: number;
  featureStroke: string;
} {
  switch (preset) {
    case 'lightburn-red':
      return {
        cutFill: 'none',
        cutFillOpacity: '0',
        cutStroke: '#FF0000',
        cutStrokeW: Math.max(0.05, strokeW),
        featureStroke: '#0000FF',
      };
    case 'black':
      return {
        cutFill: 'none',
        cutFillOpacity: '0',
        cutStroke: '#000000',
        cutStrokeW: Math.max(0.05, strokeW),
        featureStroke: '#475569',
      };
    case 'cricut-fill':
      return {
        cutFill: '#0F172A',
        cutFillOpacity: '1',
        cutStroke: 'none',
        cutStrokeW: 0,
        featureStroke: '#334155',
      };
    case 'blueprint':
    default:
      return {
        cutFill: '#2563EB',
        cutFillOpacity: '0.14',
        cutStroke: '#1D4ED8',
        cutStrokeW: Math.max(0.2, strokeW),
        featureStroke: '#0F172A',
      };
  }
}

/**
 * Projects or Z-slices a non-indexed triangle soup (`Float32Array` of `triangleCount * 9` floats in mm)
 * into a 1:1 millimeter SVG document.
 */
export function projectTriangleSoupToSvg(
  positions: Float32Array,
  options: StlToSvgOptions = {}
): StlToSvgResult {
  const t0 = performance.now();
  const warnings: string[] = [];

  const triCount = Math.floor(positions.length / 9);
  if (triCount < 1) {
    throw new Error('Triangle soup contains no valid triangles.');
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < triCount * 9; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const mode: ProjectionMode = options.mode ?? 'silhouette';
  const canonicalAxis: CanonicalProjectionAxis = normalizeProjectionAxis(options.axis ?? '+z');
  const simplifyTol = Math.max(0, Math.min(0.8, options.simplifyToleranceMm ?? 0.03));
  const highPolyThreshold = Math.max(1, options.highPolyThreshold ?? DEFAULT_HIGH_POLY_THRESHOLD);
  const preset: LaserPreset = options.preset ?? 'lightburn-red';
  const onlyFrontFacing = options.onlyFrontFacing ?? true;
  const includeSilhouette = options.includeSilhouette ?? true;

  let closedLoops: Vec2[][] = [];
  let openPaths: Vec2[][] = [];
  let featurePaths: Vec2[][] = [];
  let sliceZMm = 0;
  let usedRasterFallback = false;

  if (mode === 'z-slice') {
    sliceZMm =
      options.sliceZMm !== undefined && Number.isFinite(options.sliceZMm)
        ? options.sliceZMm
        : chooseNonCoplanarZ(positions, minZ, maxZ, options.slicePercent ?? 50);
    const sliced = extractZSliceLoops(positions, sliceZMm, simplifyTol);
    closedLoops = sliced.closedLoops;
    openPaths = sliced.openPaths;
    if (openPaths.length > 0) {
      warnings.push(
        `${openPaths.length} open segment chain(s) detected at Z=${sliceZMm.toFixed(2)}mm.`
      );
    }
    if (closedLoops.length === 0 && openPaths.length === 0) {
      warnings.push('No geometry intersected the slice plane at this Z height.');
    }
  } else {
    if (triCount > highPolyThreshold) {
      usedRasterFallback = true;
      const rawLoops = extractHighPolyRasterSilhouette(
        positions,
        canonicalAxis,
        onlyFrontFacing,
        options.rasterResolution ?? 1024
      );
      closedLoops = rawLoops
        .map((loop) => simplifyClosedLoop(loop, Math.max(0.06, simplifyTol)))
        .filter((loop) => loop.length >= 3);
      if (mode !== 'silhouette') {
        warnings.push(
          `High-poly mesh (${triCount.toLocaleString()} triangles > ${highPolyThreshold.toLocaleString()}) automatically switched to fast raster silhouette contour extraction.`
        );
      }
    } else {
      if (mode === 'silhouette' || includeSilhouette) {
        closedLoops = extractExactSilhouette(
          positions,
          canonicalAxis,
          onlyFrontFacing,
          simplifyTol
        );
      }
      if (mode === 'hlr' || mode === 'feature-edges') {
        const rawFeatures = extractFeatureEdges(
          positions,
          canonicalAxis,
          mode,
          options.creaseAngleDeg ?? 32
        );
        for (const chain of rawFeatures) {
          const simp =
            simplifyTol > 0.0005 ? rdpOpen(chain, simplifyTol * simplifyTol) : chain;
          if (simp.length >= 2) featurePaths.push(simp);
        }
      }
    }
  }

  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  let totalVertices = 0;

  const expand = (pts: Vec2[]) => {
    totalVertices += pts.length;
    for (const [u, v] of pts) {
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  };

  let outerLoops = 0;
  let holeLoops = 0;
  for (const l of closedLoops) {
    expand(l);
    if (signedArea(l) >= 0) outerLoops++;
    else holeLoops++;
  }
  for (const o of openPaths) expand(o);
  for (const f of featurePaths) expand(f);

  const hasContent = Number.isFinite(minU);
  const rawW = hasContent ? Math.max(0.1, maxU - minU) : 10;
  const rawH = hasContent ? Math.max(0.1, maxV - minV) : 10;
  const padMm = Math.max(0, options.paddingMm ?? 2.0);
  const svgW = rawW + padMm * 2;
  const svgH = rawH + padMm * 2;

  const toSvg = (p: Vec2): Vec2 => [p[0] - minU + padMm, maxV - p[1] + padMm];

  const compoundClosedD = closedLoops
    .map((loop) => loopToSvgPathD(loop, toSvg, true, Boolean(options.smoothCurves)))
    .filter(Boolean)
    .join(' ');

  const openPathDs = openPaths
    .map((p) => loopToSvgPathD(p, toSvg, false, false))
    .filter(Boolean);

  const featurePathDs = featurePaths
    .map((p) => loopToSvgPathD(p, toSvg, false, false))
    .filter(Boolean);

  const strokeW = Math.max(0.05, options.strokeWidthMm ?? 0.15);
  const style = getPresetStyling(preset, strokeW);

  const modeComment =
    mode === 'z-slice'
      ? `Z-Slice at Z=${sliceZMm.toFixed(2)}mm`
      : `Orthographic Projection (${canonicalAxis.toUpperCase()} · ${mode.toUpperCase()})`;

  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!-- Generated by @flatsolid/stl-to-svg | ${modeComment} | Exact 1:1 mm (${rawW.toFixed(2)}mm x ${rawH.toFixed(2)}mm) -->`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(svgW)}mm" height="${fmt(svgH)}mm" viewBox="0 0 ${fmt(svgW)} ${fmt(svgH)}">`,
    `  <g id="cut-contours">`,
  ];

  if (compoundClosedD) {
    const strokeAttr =
      style.cutStroke === 'none'
        ? `stroke="none"`
        : `stroke="${style.cutStroke}" stroke-width="${fmt(style.cutStrokeW)}" stroke-linecap="round" stroke-linejoin="round"`;
    const fillAttr =
      style.cutFill === 'none'
        ? `fill="none"`
        : `fill="${style.cutFill}" fill-opacity="${style.cutFillOpacity}"`;
    lines.push(
      `    <path d="${compoundClosedD}" ${fillAttr} ${strokeAttr} fill-rule="evenodd" />`
    );
  }

  if (openPathDs.length > 0) {
    lines.push(
      `    <g id="open-paths" fill="none" stroke="#EF4444" stroke-width="${fmt(Math.max(0.2, strokeW))}" stroke-linecap="round">`
    );
    for (const d of openPathDs) lines.push(`      <path d="${d}" />`);
    lines.push(`    </g>`);
  }

  lines.push(`  </g>`);

  if (featurePathDs.length > 0) {
    lines.push(
      `  <g id="feature-lines" fill="none" stroke="${style.featureStroke}" stroke-width="${fmt(Math.max(0.1, strokeW * 0.7))}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.82">`
    );
    for (const d of featurePathDs) lines.push(`    <path d="${d}" />`);
    lines.push(`  </g>`);
  }

  lines.push(`</svg>`);

  const svgMarkup = lines.join('\n');
  const svgSizeBytes = new TextEncoder().encode(svgMarkup).byteLength;

  return {
    svgMarkup,
    svgSizeBytes,
    mode,
    axis: canonicalAxis,
    widthMm: rawW,
    heightMm: rawH,
    svgWidthMm: svgW,
    svgHeightMm: svgH,
    sliceZMm,
    closedPaths: closedLoops.length,
    outerLoops,
    holeLoops,
    brokenSegments: openPaths.length,
    featureSegments: featurePaths.length,
    totalVertices,
    triangleCount: triCount,
    usedRasterFallback,
    conversionTimeMs: performance.now() - t0,
    warnings,
    closedLoops,
    openPaths,
    featurePaths,
    sourceSizeMm: {
      x: Math.max(0, maxX - minX),
      y: Math.max(0, maxY - minY),
      z: Math.max(0, maxZ - minZ),
    },
  };
}

/**
 * One-shot pure-TypeScript STL buffer (`ArrayBuffer`, `Uint8Array`, `DataView`, or Node `Buffer`)
 * to exact 1:1 mm SVG converter. Supports Binary & ASCII STL files with zero Three.js dependency.
 */
export function projectStlBufferToSvg(
  input: StlBinaryInput,
  options: StlToSvgOptions = {}
): StlToSvgResult {
  const t0 = performance.now();
  const parsed = parseStlToPositions(input, {
    centerAndGround: options.centerAndGround ?? true,
  });
  const result = projectTriangleSoupToSvg(parsed.positions, options);
  return {
    ...result,
    inputFormat: parsed.inputFormat,
    conversionTimeMs: performance.now() - t0,
  };
}
