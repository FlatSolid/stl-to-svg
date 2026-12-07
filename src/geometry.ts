import type { Vec2 } from './types.js';

export const MIN_EDGE_LEN_MM = 0.012;
export const COLLINEAR_EPS_MM = 0.002;
export const MIN_POLY_AREA_MM2 = 0.004;

/**
 * Computes signed 2D polygon area using the shoelace formula.
 * Positive = counter-clockwise (outer ring in CAD Y-up); negative = clockwise (hole ring).
 */
export function signedArea(ring: Vec2[]): number {
  let a = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % n];
    a += x1 * y2 - x2 * y1;
  }
  return a * 0.5;
}

/**
 * Removes micro-edges, collinear vertices, and degenerate rings, then enforces CCW (`wantCCW = true`)
 * or CW (`wantCCW = false`) winding order.
 */
export function cleanRing(raw: Vec2[], wantCCW: boolean): Vec2[] {
  if (raw.length < 3) return [];

  const dedup: Vec2[] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    if (dedup.length === 0) {
      dedup.push([p[0], p[1]]);
    } else {
      const prev = dedup[dedup.length - 1];
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= MIN_EDGE_LEN_MM) {
        dedup.push([p[0], p[1]]);
      }
    }
  }
  while (
    dedup.length > 2 &&
    Math.hypot(
      dedup[0][0] - dedup[dedup.length - 1][0],
      dedup[0][1] - dedup[dedup.length - 1][1]
    ) < MIN_EDGE_LEN_MM
  ) {
    dedup.pop();
  }
  if (dedup.length < 3) return [];

  let pts = dedup;
  for (let iter = 0; iter < 3; iter++) {
    const next: Vec2[] = [];
    const n = pts.length;
    if (n < 3) break;
    let removedAny = false;
    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n];
      const curr = pts[i];
      const nxt = pts[(i + 1) % n];
      const dx = nxt[0] - prev[0];
      const dy = nxt[1] - prev[1];
      const span = Math.hypot(dx, dy);
      if (span < MIN_EDGE_LEN_MM) {
        removedAny = true;
        continue;
      }
      const cross = Math.abs((curr[0] - prev[0]) * dy - (curr[1] - prev[1]) * dx);
      const perp = cross / span;
      const dot1 = (curr[0] - prev[0]) * dx + (curr[1] - prev[1]) * dy;
      const dot2 = (nxt[0] - curr[0]) * dx + (nxt[1] - curr[1]) * dy;
      if (perp < COLLINEAR_EPS_MM && dot1 > 0 && dot2 > 0) {
        removedAny = true;
        continue;
      }
      next.push(curr);
    }
    pts = next;
    if (!removedAny) break;
  }

  if (pts.length < 3) return [];
  const area = signedArea(pts);
  if (Math.abs(area) < MIN_POLY_AREA_MM2) return [];

  if ((wantCCW && area < 0) || (!wantCCW && area > 0)) {
    pts.reverse();
  }
  return pts;
}

function pointSegmentDistSq(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const px = a[0] + t * dx;
  const py = a[1] + t * dy;
  return (p[0] - px) ** 2 + (p[1] - py) ** 2;
}

/**
 * Ramer-Douglas-Peucker simplification for an open 2D polyline using squared tolerance `epsSq`.
 */
export function rdpOpen(pts: Vec2[], epsSq: number): Vec2[] {
  if (pts.length <= 2) return pts;
  const first = pts[0];
  const last = pts[pts.length - 1];
  let maxDistSq = -1;
  let splitIdx = 0;

  for (let i = 1; i < pts.length - 1; i++) {
    const dSq = pointSegmentDistSq(pts[i], first, last);
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      splitIdx = i;
    }
  }

  if (maxDistSq > epsSq) {
    const left = rdpOpen(pts.slice(0, splitIdx + 1), epsSq);
    const right = rdpOpen(pts.slice(splitIdx), epsSq);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

/**
 * Seam-invariant Ramer-Douglas-Peucker simplification for a closed 2D loop.
 * Splits at the sharpest corner and farthest antipodal vertex so corners are never rounded off.
 */
export function simplifyClosedLoop(ring: Vec2[], toleranceMm: number): Vec2[] {
  if (ring.length <= 3) return ring;

  const stripped: Vec2[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const prev = ring[(i - 1 + n) % n];
    const curr = ring[i];
    const nxt = ring[(i + 1) % n];
    if (pointSegmentDistSq(curr, prev, nxt) > 1e-8) {
      stripped.push(curr);
    }
  }
  const base = stripped.length >= 3 ? stripped : ring;
  if (toleranceMm <= 0.0005 || base.length <= 4) return base;

  let cornerIdx = 0;
  let minCos = 2;
  const m = base.length;
  for (let i = 0; i < m; i++) {
    const p0 = base[(i - 1 + m) % m];
    const p1 = base[i];
    const p2 = base[(i + 1) % m];
    const ux = p1[0] - p0[0];
    const uy = p1[1] - p0[1];
    const vx = p2[0] - p1[0];
    const vy = p2[1] - p1[1];
    const lu = Math.hypot(ux, uy) || 1;
    const lv = Math.hypot(vx, vy) || 1;
    const cosAngle = (ux * vx + uy * vy) / (lu * lv);
    if (cosAngle < minCos) {
      minCos = cosAngle;
      cornerIdx = i;
    }
  }

  const rotated: Vec2[] = [...base.slice(cornerIdx), ...base.slice(0, cornerIdx)];

  let farIdx = Math.floor(rotated.length / 2);
  let maxDistSq = -1;
  for (let i = 1; i < rotated.length; i++) {
    const dSq =
      (rotated[i][0] - rotated[0][0]) ** 2 + (rotated[i][1] - rotated[0][1]) ** 2;
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      farIdx = i;
    }
  }

  const epsSq = toleranceMm * toleranceMm;
  const half1 = rdpOpen(rotated.slice(0, farIdx + 1), epsSq);
  const half2 = rdpOpen([...rotated.slice(farIdx), rotated[0]], epsSq);
  const merged = [...half1.slice(0, -1), ...half2.slice(0, -1)];

  return merged.length >= 3 ? merged : base;
}
