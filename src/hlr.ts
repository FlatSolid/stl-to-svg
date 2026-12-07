import type { FeatureEdgeMode, ProjectionAxis, Vec2 } from './types.js';
import {
  getAxisViewDir,
  normalizeProjectionAxis,
  projectPointWithDepth,
} from './axes.js';

interface ProjectedTri {
  u0: number;
  v0: number;
  d0: number;
  u1: number;
  v1: number;
  d1: number;
  u2: number;
  v2: number;
  d2: number;
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  maxD: number;
  invDenom: number;
}

interface FeatureEdge3D {
  u0: number;
  v0: number;
  d0: number;
  u1: number;
  v1: number;
  d1: number;
  hasFront: boolean;
}

function chainSegments2D(segs: Array<[Vec2, Vec2]>): Vec2[][] {
  if (segs.length === 0) return [];
  const ptKey = (p: Vec2) => `${Math.round(p[0] * 200) || 0},${Math.round(p[1] * 200) || 0}`;
  const adjMap = new Map<string, number[]>();
  for (let i = 0; i < segs.length; i++) {
    const a = ptKey(segs[i][0]);
    const b = ptKey(segs[i][1]);
    let la = adjMap.get(a);
    if (!la) {
      la = [];
      adjMap.set(a, la);
    }
    la.push(i);
    let lb = adjMap.get(b);
    if (!lb) {
      lb = [];
      adjMap.set(b, lb);
    }
    lb.push(i);
  }

  const used = new Uint8Array(segs.length);
  const chains: Vec2[][] = [];

  const extendFromEnd = (chain: Vec2[]) => {
    while (true) {
      const tail = chain[chain.length - 1];
      const tk = ptKey(tail);
      const cands = adjMap.get(tk);
      if (!cands) break;
      let nextIdx = -1;
      let nextPt: Vec2 | null = null;
      for (const idx of cands) {
        if (used[idx]) continue;
        nextIdx = idx;
        nextPt = ptKey(segs[idx][0]) === tk ? segs[idx][1] : segs[idx][0];
        break;
      }
      if (nextIdx === -1 || !nextPt) break;
      used[nextIdx] = 1;
      chain.push(nextPt);
    }
  };

  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: Vec2[] = [segs[i][0], segs[i][1]];
    extendFromEnd(chain);
    chain.reverse();
    extendFromEnd(chain);
    chains.push(chain);
  }

  return chains;
}

/**
 * Extracts sharp dihedral, silhouette, and open-boundary feature edges from a triangle soup
 * along any of the 6 orthographic projection axes (`+z`, `-z`, `+x`, `-x`, `+y`, `-y`, or CAD aliases).
 *
 * - `mode === 'feature-edges'` (or `'wireframe'`): returns ALL sharp feature edges (including back-facing/occluded).
 * - `mode === 'hlr'`: applies orthographic Hidden-Line Removal via a 2D spatial acceleration grid of
 *   front-facing occluder triangles, culling back edges and clipping partially occluded edges.
 */
export function extractFeatureEdges(
  positions: Float32Array,
  axis: ProjectionAxis = '+z',
  mode: FeatureEdgeMode = 'hlr',
  creaseAngleDeg = 32
): Vec2[][] {
  const triCount = Math.floor(positions.length / 9);
  if (triCount === 0) return [];

  const canonicalAxis = normalizeProjectionAxis(axis);
  const isHlr = mode === 'hlr';
  const [vx, vy, vz] = getAxisViewDir(canonicalAxis);
  const cosThresh = Math.cos((Math.max(5, Math.min(89, creaseAngleDeg)) * Math.PI) / 180);

  // Weld vertices to detect shared edges & dihedral angles
  const vertMap = new Map<string, number>();
  const vertCoords: Array<[number, number, number]> = [];
  let nextVertId = 0;

  const getV = (x: number, y: number, z: number): number => {
    const k = `${Math.round(x * 2000) || 0},${Math.round(y * 2000) || 0},${Math.round(z * 2000) || 0}`;
    const ex = vertMap.get(k);
    if (ex !== undefined) return ex;
    const id = nextVertId++;
    vertMap.set(k, id);
    vertCoords.push([x, y, z]);
    return id;
  };

  interface EdgeAdj {
    u: number;
    v: number;
    normals: Array<[number, number, number]>;
    dots: number[];
  }
  const edgeMap = new Map<string, EdgeAdj>();

  const addEdge = (u: number, v: number, nx: number, ny: number, nz: number, dot: number) => {
    const a = u < v ? u : v;
    const b = u < v ? v : u;
    const key = `${a}_${b}`;
    let entry = edgeMap.get(key);
    if (!entry) {
      entry = { u: a, v: b, normals: [], dots: [] };
      edgeMap.set(key, entry);
    }
    entry.normals.push([nx, ny, nz]);
    entry.dots.push(dot);
  };

  const occluders: ProjectedTri[] = [];
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  let minDepth = Infinity;
  let maxDepth = -Infinity;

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
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-10) continue;
    const unx = nx / len;
    const uny = ny / len;
    const unz = nz / len;
    const dot = unx * vx + uny * vy + unz * vz;

    const v0 = getV(ax, ay, az);
    const v1 = getV(bx, by, bz);
    const v2 = getV(cx, cy, cz);
    if (v0 === v1 || v1 === v2 || v2 === v0) continue;

    addEdge(v0, v1, unx, uny, unz, dot);
    addEdge(v1, v2, unx, uny, unz, dot);
    addEdge(v2, v0, unx, uny, unz, dot);

    if (isHlr && dot > 1e-4) {
      const [u0, vv0, d0] = projectPointWithDepth(ax, ay, az, canonicalAxis);
      const [u1, vv1, d1] = projectPointWithDepth(bx, by, bz, canonicalAxis);
      const [u2, vv2, d2] = projectPointWithDepth(cx, cy, cz, canonicalAxis);

      const denom = (vv1 - vv2) * (u0 - u2) + (u2 - u1) * (vv0 - vv2);
      if (Math.abs(denom) > 1e-7) {
        const tMinU = Math.min(u0, u1, u2);
        const tMaxU = Math.max(u0, u1, u2);
        const tMinV = Math.min(vv0, vv1, vv2);
        const tMaxV = Math.max(vv0, vv1, vv2);
        if (tMinU < minU) minU = tMinU;
        if (tMaxU > maxU) maxU = tMaxU;
        if (tMinV < minV) minV = tMinV;
        if (tMaxV > maxV) maxV = tMaxV;
        const tMaxD = Math.max(d0, d1, d2);
        const tMinD = Math.min(d0, d1, d2);
        if (tMinD < minDepth) minDepth = tMinD;
        if (tMaxD > maxDepth) maxDepth = tMaxD;

        occluders.push({
          u0,
          v0: vv0,
          d0,
          u1,
          v1: vv1,
          d1,
          u2,
          v2: vv2,
          d2,
          minU: tMinU,
          maxU: tMaxU,
          minV: tMinV,
          maxV: tMaxV,
          maxD: tMaxD,
          invDenom: 1 / denom,
        });
      }
    }
  }

  // Collect candidate sharp / silhouette / boundary feature edges
  const candidates: FeatureEdge3D[] = [];
  for (const adj of edgeMap.values()) {
    const hasFront = adj.dots.some((d) => d > 0.04);
    if (isHlr && !hasFront) continue;

    let isFeature = false;
    if (adj.normals.length === 1) {
      isFeature = true;
    } else if (adj.normals.length >= 2) {
      const n0 = adj.normals[0];
      const n1 = adj.normals[1];
      const d0 = adj.dots[0];
      const d1 = adj.dots[1];
      const cosDihedral = n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2];
      if (
        cosDihedral < cosThresh ||
        (d0 > 0.04 && d1 <= 0.04) ||
        (d1 > 0.04 && d0 <= 0.04)
      ) {
        isFeature = true;
      }
    }
    if (!isFeature) continue;

    const [ax, ay, az] = vertCoords[adj.u];
    const [bx, by, bz] = vertCoords[adj.v];
    const [u0, v0, d0] = projectPointWithDepth(ax, ay, az, canonicalAxis);
    const [u1, v1, d1] = projectPointWithDepth(bx, by, bz, canonicalAxis);
    if (Math.hypot(u1 - u0, v1 - v0) < 0.04) continue;

    candidates.push({ u0, v0, d0, u1, v1, d1, hasFront });
  }

  if (!isHlr || occluders.length === 0) {
    const segSet = new Set<string>();
    const rawSegs: Array<[Vec2, Vec2]> = [];
    for (const e of candidates) {
      const k1 = `${Math.round(e.u0 * 100)},${Math.round(e.v0 * 100)}`;
      const k2 = `${Math.round(e.u1 * 100)},${Math.round(e.v1 * 100)}`;
      const key = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
      if (segSet.has(key)) continue;
      segSet.add(key);
      rawSegs.push([
        [e.u0, e.v0],
        [e.u1, e.v1],
      ]);
    }
    return chainSegments2D(rawSegs);
  }

  // Build 2D uniform spatial acceleration grid over front-facing occluder triangles
  const GRID_N = 48;
  const spanU = Math.max(1e-3, maxU - minU);
  const spanV = Math.max(1e-3, maxV - minV);
  const cells: number[][] = Array.from({ length: GRID_N * GRID_N }, () => []);

  for (let i = 0; i < occluders.length; i++) {
    const tri = occluders[i];
    const gx0 = Math.max(
      0,
      Math.min(GRID_N - 1, Math.floor(((tri.minU - minU) / spanU) * GRID_N))
    );
    const gx1 = Math.max(
      0,
      Math.min(GRID_N - 1, Math.floor(((tri.maxU - minU) / spanU) * GRID_N))
    );
    const gy0 = Math.max(
      0,
      Math.min(GRID_N - 1, Math.floor(((tri.minV - minV) / spanV) * GRID_N))
    );
    const gy1 = Math.max(
      0,
      Math.min(GRID_N - 1, Math.floor(((tri.maxV - minV) / spanV) * GRID_N))
    );
    for (let gy = gy0; gy <= gy1; gy++) {
      const row = gy * GRID_N;
      for (let gx = gx0; gx <= gx1; gx++) {
        cells[row + gx].push(i);
      }
    }
  }

  const depthEps = Math.max(0.03, (maxDepth - minDepth) * 0.002);

  const isPointOccluded = (u: number, v: number, depth: number): boolean => {
    const gx = Math.max(0, Math.min(GRID_N - 1, Math.floor(((u - minU) / spanU) * GRID_N)));
    const gy = Math.max(0, Math.min(GRID_N - 1, Math.floor(((v - minV) / spanV) * GRID_N)));
    const bucket = cells[gy * GRID_N + gx];

    for (let k = 0; k < bucket.length; k++) {
      const tri = occluders[bucket[k]];
      if (tri.maxD <= depth + depthEps) continue;
      if (u < tri.minU || u > tri.maxU || v < tri.minV || v > tri.maxV) continue;

      const w0 =
        ((tri.v1 - tri.v2) * (u - tri.u2) + (tri.u2 - tri.u1) * (v - tri.v2)) *
        tri.invDenom;
      if (w0 < -1e-4) continue;
      const w1 =
        ((tri.v2 - tri.v0) * (u - tri.u2) + (tri.u0 - tri.u2) * (v - tri.v2)) *
        tri.invDenom;
      if (w1 < -1e-4) continue;
      const w2 = 1 - w0 - w1;
      if (w2 < -1e-4) continue;

      const triDepth = w0 * tri.d0 + w1 * tri.d1 + w2 * tri.d2;
      if (triDepth > depth + depthEps) {
        return true;
      }
    }
    return false;
  };

  // Subdivide and depth-test each feature edge
  const segSet = new Set<string>();
  const visibleSegs: Array<[Vec2, Vec2]> = [];

  for (const e of candidates) {
    const len2d = Math.hypot(e.u1 - e.u0, e.v1 - e.v0);
    const steps = Math.max(3, Math.min(28, Math.ceil(len2d / 1.2)));

    let runStart = -1;
    const emitRun = (sIdx: number, eIdx: number) => {
      const tA = sIdx / steps;
      const tB = eIdx / steps;
      const p1: Vec2 = [e.u0 + (e.u1 - e.u0) * tA, e.v0 + (e.v1 - e.v0) * tA];
      const p2: Vec2 = [e.u0 + (e.u1 - e.u0) * tB, e.v0 + (e.v1 - e.v0) * tB];
      if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) < 0.05) return;
      const k1 = `${Math.round(p1[0] * 100)},${Math.round(p1[1] * 100)}`;
      const k2 = `${Math.round(p2[0] * 100)},${Math.round(p2[1] * 100)}`;
      const key = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
      if (segSet.has(key)) return;
      segSet.add(key);
      visibleSegs.push([p1, p2]);
    };

    for (let s = 0; s < steps; s++) {
      const tm = (s + 0.5) / steps;
      const um = e.u0 + (e.u1 - e.u0) * tm;
      const vm = e.v0 + (e.v1 - e.v0) * tm;
      const dm = e.d0 + (e.d1 - e.d0) * tm;
      const visible = !isPointOccluded(um, vm, dm);
      if (visible) {
        if (runStart === -1) runStart = s;
      } else if (runStart !== -1) {
        emitRun(runStart, s);
        runStart = -1;
      }
    }
    if (runStart !== -1) {
      emitRun(runStart, steps);
    }
  }

  return chainSegments2D(visibleSegs);
}
