import type { ProjectionAxis, Vec2 } from './types.js';
import {
  getAxisViewDir,
  normalizeProjectionAxis,
  projectPoint2D,
} from './axes.js';

/**
 * Exact 16-case directed Marching Squares table with integer half-step keys.
 * Every crossed grid edge has in-degree = 1 and out-degree = 1, guaranteeing
 * 100% closed loops with ZERO broken/open segments.
 * Edge codes: 0=Top, 1=Right, 2=Bottom, 3=Left.
 */
const MS_TABLE: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [],                 // 0: 0000
  [[3, 2]],           // 1: BL
  [[2, 1]],           // 2: BR
  [[3, 1]],           // 3: BL, BR
  [[1, 0]],           // 4: TR
  [[1, 0], [3, 2]],   // 5: TR, BL (saddle)
  [[2, 0]],           // 6: TR, BR
  [[3, 0]],           // 7: ~TL
  [[0, 3]],           // 8: TL
  [[0, 2]],           // 9: TL, BL
  [[0, 3], [2, 1]],   // 10: TL, BR (saddle)
  [[0, 1]],           // 11: ~TR
  [[1, 3]],           // 12: TL, TR
  [[1, 2]],           // 13: ~BR
  [[2, 3]],           // 14: ~BL
  [],                 // 15: 1111
];

function edgePoint2x(x: number, y: number, edge: number): [number, number] {
  switch (edge) {
    case 0:
      return [2 * x + 1, 2 * y]; // Top
    case 1:
      return [2 * x + 2, 2 * y + 1]; // Right
    case 2:
      return [2 * x + 1, 2 * y + 2]; // Bottom
    default:
      return [2 * x, 2 * y + 1]; // Left
  }
}

/**
 * Extracts 100% closed Marching Squares contours from a binary `Uint8Array` mask (0 or 1).
 * Automatically pads by 1 zero pixel on all sides so contours touching the edge still close cleanly.
 * Returned coordinates are in pixel space `[0..width, 0..height]` (Y-down grid coordinates).
 */
export function extractClosedContoursFromMask(
  rawMask: Uint8Array,
  width: number,
  height: number
): Vec2[][] {
  const pw = width + 2;
  const ph = height + 2;
  const mask = new Uint8Array(pw * ph);

  for (let y = 0; y < height; y++) {
    const srcRow = y * width;
    const dstRow = (y + 1) * pw + 1;
    for (let x = 0; x < width; x++) {
      mask[dstRow + x] = rawMask[srcRow + x] ? 1 : 0;
    }
  }

  const stride = pw * 2 + 4;
  const nextMap = new Map<number, number>();
  const keyCoords = new Map<number, [number, number]>();

  for (let y = 0; y < ph - 1; y++) {
    const row0 = y * pw;
    const row1 = (y + 1) * pw;
    for (let x = 0; x < pw - 1; x++) {
      const code =
        (mask[row0 + x] << 3) |
        (mask[row0 + x + 1] << 2) |
        (mask[row1 + x + 1] << 1) |
        mask[row1 + x];
      if (code === 0 || code === 15) continue;

      const segs = MS_TABLE[code];
      for (let s = 0; s < segs.length; s++) {
        const [eFrom, eTo] = segs[s];
        const [ax, ay] = edgePoint2x(x, y, eFrom);
        const [bx, by] = edgePoint2x(x, y, eTo);
        const kA = ay * stride + ax;
        const kB = by * stride + bx;
        nextMap.set(kA, kB);
        keyCoords.set(kA, [ax, ay]);
      }
    }
  }

  const visited = new Set<number>();
  const loops: Vec2[][] = [];

  for (const startKey of nextMap.keys()) {
    if (visited.has(startKey)) continue;
    const loop: Vec2[] = [];
    let cur: number | undefined = startKey;

    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      const c = keyCoords.get(cur);
      if (c) {
        // Subtract 1-pixel padding offset so pixel center (x, y) maps to (x + 0.5, y + 0.5)
        loop.push([c[0] * 0.5 - 0.5, c[1] * 0.5 - 0.5]);
      }
      cur = nextMap.get(cur);
    }

    if (loop.length >= 3) {
      loops.push(loop);
    }
  }

  return loops;
}

/**
 * Chaikin corner-cutting smoothing for closed loops (turns staircase pixel contours into smooth curves).
 */
export function chaikinSmoothClosed(ring: Vec2[], iterations = 1): Vec2[] {
  let pts = ring;
  for (let iter = 0; iter < iterations; iter++) {
    const n = pts.length;
    if (n < 3) break;
    const next: Vec2[] = new Array(n * 2);
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      next[i * 2] = [a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25];
      next[i * 2 + 1] = [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75];
    }
    pts = next;
  }
  return pts;
}

/**
 * Fast offscreen CPU triangle silhouette rasterizer + Marching Squares contour extraction
 * for high-poly (>200k triangle) STLs. Runs identically in Node.js and Web Workers with zero DOM
 * dependencies and outputs exact 1:1 millimeter closed loops in projected CAD 2D coordinates
 * (CCW outer contours, CW interior holes).
 */
export function extractHighPolyRasterSilhouette(
  positions: Float32Array,
  axis: ProjectionAxis = '+z',
  onlyFrontFacing = true,
  maxGridDim = 1024
): Vec2[][] {
  const triCount = Math.floor(positions.length / 9);
  if (triCount === 0) return [];

  const canonicalAxis = normalizeProjectionAxis(axis);

  // Pass 1: exact 2D projected bounding box
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;

  for (let i = 0; i < positions.length; i += 3) {
    const [u, v] = projectPoint2D(
      positions[i],
      positions[i + 1],
      positions[i + 2],
      canonicalAxis
    );
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const spanU = Math.max(1e-3, maxU - minU);
  const spanV = Math.max(1e-3, maxV - minV);
  const maxSpan = Math.max(spanU, spanV);

  const clampedRes = Math.max(256, Math.min(2048, Math.round(maxGridDim)));
  const pxPerMm = (clampedRes - 4) / maxSpan;
  const gridW = Math.max(8, Math.ceil(spanU * pxPerMm) + 4);
  const gridH = Math.max(8, Math.ceil(spanV * pxPerMm) + 4);

  const mask = new Uint8Array(gridW * gridH);
  const [vx, vy, vz] = getAxisViewDir(canonicalAxis);
  const padPx = 2;

  // Pass 2: fast edge-function triangle rasterization into binary mask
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

    if (onlyFrontFacing) {
      const abx = bx - ax;
      const aby = by - ay;
      const abz = bz - az;
      const acx = cx - ax;
      const acy = cy - ay;
      const acz = cz - az;
      const nx = aby * acz - abz * acy;
      const ny = abz * acx - abx * acz;
      const nz = abx * acy - aby * acx;
      if (nx * vx + ny * vy + nz * vz <= 0) continue;
    }

    const [u0, v0] = projectPoint2D(ax, ay, az, canonicalAxis);
    const [u1, v1] = projectPoint2D(bx, by, bz, canonicalAxis);
    const [u2, v2] = projectPoint2D(cx, cy, cz, canonicalAxis);

    const x0 = (u0 - minU) * pxPerMm + padPx;
    const y0 = (maxV - v0) * pxPerMm + padPx;
    const x1 = (u1 - minU) * pxPerMm + padPx;
    const y1 = (maxV - v1) * pxPerMm + padPx;
    const x2 = (u2 - minU) * pxPerMm + padPx;
    const y2 = (maxV - v2) * pxPerMm + padPx;

    let area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (Math.abs(area) < 1e-6) {
      const mx = Math.floor((x0 + x1 + x2) / 3);
      const my = Math.floor((y0 + y1 + y2) / 3);
      if (mx >= 0 && mx < gridW && my >= 0 && my < gridH) {
        mask[my * gridW + mx] = 1;
      }
      continue;
    }

    let px0 = x0;
    let py0 = y0;
    let px1 = x1;
    let py1 = y1;
    let px2 = x2;
    let py2 = y2;
    if (area < 0) {
      px1 = x2;
      py1 = y2;
      px2 = x1;
      py2 = y1;
      area = -area;
    }

    const minX = Math.max(0, Math.floor(Math.min(px0, px1, px2)));
    const maxX = Math.min(gridW - 1, Math.ceil(Math.max(px0, px1, px2)));
    const minY = Math.max(0, Math.floor(Math.min(py0, py1, py2)));
    const maxY = Math.min(gridH - 1, Math.ceil(Math.max(py0, py1, py2)));

    if (minX === maxX && minY === maxY) {
      mask[minY * gridW + minX] = 1;
      continue;
    }

    const dx01 = px1 - px0;
    const dy01 = py1 - py0;
    const dx12 = px2 - px1;
    const dy12 = py2 - py1;
    const dx20 = px0 - px2;
    const dy20 = py0 - py2;

    for (let py = minY; py <= maxY; py++) {
      const sy = py + 0.5;
      const rowOff = py * gridW;
      for (let px = minX; px <= maxX; px++) {
        if (mask[rowOff + px]) continue;
        const sx = px + 0.5;
        const e0 = (sx - px0) * dy01 - (sy - py0) * dx01;
        if (e0 > 0) continue;
        const e1 = (sx - px1) * dy12 - (sy - py1) * dx12;
        if (e1 > 0) continue;
        const e2 = (sx - px2) * dy20 - (sy - py2) * dx20;
        if (e2 > 0) continue;
        mask[rowOff + px] = 1;
      }
    }
  }

  // Pass 3: Marching Squares -> exact 1:1 mm closed loops
  const pixelLoops = extractClosedContoursFromMask(mask, gridW, gridH);
  const invScale = 1 / pxPerMm;
  const mmLoops: Vec2[][] = [];

  for (const loop of pixelLoops) {
    const smoothed = chaikinSmoothClosed(loop, 1);
    const mmLoop: Vec2[] = new Array(smoothed.length);
    for (let i = 0; i < smoothed.length; i++) {
      const u = minU + (smoothed[i][0] - padPx) * invScale;
      const v = maxV - (smoothed[i][1] - padPx) * invScale;
      // Reverse loop so outer becomes CCW in CAD Y-up and holes become CW
      mmLoop[smoothed.length - 1 - i] = [u, v];
    }
    if (mmLoop.length >= 3) {
      mmLoops.push(mmLoop);
    }
  }

  return mmLoops;
}
