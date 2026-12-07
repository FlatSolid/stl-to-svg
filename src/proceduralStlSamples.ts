import earcut from 'earcut';
import {
  Clipper,
  FillRule,
  Path64,
  Paths64,
  Point64,
} from 'clipper2-js';
import type { StlSampleId, StlSampleMetadata } from './types.js';

const SCALE = 10000;

type Pt2 = [number, number];

interface Solid2D {
  outer: Pt2[];
  holes: Pt2[][];
  area: number;
}

export const STL_SAMPLE_CATALOG: readonly StlSampleMetadata[] = [
  {
    id: 'sculpted-medallion',
    name: 'Scalloped Rosette Medallion',
    description: '12-lobe stepped rosette flange with 6 radial bolt holes and central bore',
    approxDimensionsMm: [84.4, 84.4, 14.0],
  },
  {
    id: 'mounting-bracket',
    name: 'Gusseted Mounting Bracket',
    description: 'Stepped actuator flange bracket with 4 M6 holes, 2 stadium slots, and stiffening ribs',
    approxDimensionsMm: [92.0, 64.0, 18.0],
  },
  {
    id: 'precision-gear',
    name: 'Stepped Cam & Timing Pulley',
    description: '24-tooth pulley with 5 lightening windows, eccentric cam lobe, and keyed shaft bore',
    approxDimensionsMm: [77.2, 77.2, 14.0],
  },
] as const;

function signedArea2D(ring: Pt2[]): number {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % n];
    a += x1 * y2 - x2 * y1;
  }
  return a * 0.5;
}

function orientRing(ring: Pt2[], ccw: boolean): Pt2[] {
  const a = signedArea2D(ring);
  if ((ccw && a < 0) || (!ccw && a > 0)) {
    return [...ring].reverse();
  }
  return ring;
}

function pointInRing(pt: Pt2, ring: Pt2[]): boolean {
  let inside = false;
  const [px, py] = pt;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function toPath64(ring: Pt2[]): Path64 {
  const p = new Path64();
  for (const [x, y] of ring) {
    p.push(new Point64(Math.round(x * SCALE), Math.round(y * SCALE)));
  }
  return p;
}

function collectSolidsFromPaths(paths: Paths64): Solid2D[] {
  const outers: Solid2D[] = [];
  const holes: Array<{ ring: Pt2[] }> = [];
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i];
    if (p.length < 3) continue;
    const ring: Pt2[] = [];
    for (let j = 0; j < p.length; j++) {
      ring.push([Number(p[j].x) / SCALE, Number(p[j].y) / SCALE]);
    }
    const a = signedArea2D(ring);
    if (Math.abs(a) < 1e-4) continue;
    if (a > 0) outers.push({ outer: orientRing(ring, true), holes: [], area: a });
    else holes.push({ ring: orientRing(ring, false) });
  }
  outers.sort((a, b) => a.area - b.area);
  for (const h of holes) {
    for (const o of outers) {
      if (pointInRing(h.ring[0], o.outer)) {
        o.holes.push(h.ring);
        break;
      }
    }
  }
  return outers;
}

function clipperSolids(subjectRings: Pt2[][], clipRings: Pt2[][] = []): Solid2D[] {
  const sub = new Paths64();
  for (const r of subjectRings) sub.push(toPath64(r));
  if (clipRings.length > 0) {
    const clp = new Paths64();
    for (const r of clipRings) clp.push(toPath64(r));
    return collectSolidsFromPaths(Clipper.Difference(sub, clp, FillRule.NonZero));
  }
  return collectSolidsFromPaths(Clipper.Union(sub, undefined, FillRule.NonZero));
}

function circlePts(cx: number, cy: number, r: number, n = 48, ccw = true): Pt2[] {
  const pts: Pt2[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 * (ccw ? 1 : -1);
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

function rosettePts(
  cx: number,
  cy: number,
  rBase: number,
  amp: number,
  lobes: number,
  segs = 360,
  phase = 0
): Pt2[] {
  const pts: Pt2[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const r = rBase + amp * Math.cos(lobes * a + phase);
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

function roundedRectPts(
  cx: number,
  cy: number,
  w: number,
  h: number,
  r: number,
  segs = 12
): Pt2[] {
  const hw = w / 2;
  const hh = h / 2;
  const cr = Math.min(r, hw * 0.45, hh * 0.45);
  const corners = [
    { x: cx + hw - cr, y: cy - hh + cr, a0: -Math.PI / 2, a1: 0 },
    { x: cx + hw - cr, y: cy + hh - cr, a0: 0, a1: Math.PI / 2 },
    { x: cx - hw + cr, y: cy + hh - cr, a0: Math.PI / 2, a1: Math.PI },
    { x: cx - hw + cr, y: cy - hh + cr, a0: Math.PI, a1: (Math.PI * 3) / 2 },
  ];
  const pts: Pt2[] = [];
  for (const c of corners) {
    for (let i = 0; i <= segs; i++) {
      const a = c.a0 + ((c.a1 - c.a0) * i) / segs;
      pts.push([c.x + Math.cos(a) * cr, c.y + Math.sin(a) * cr]);
    }
  }
  return pts;
}

function stadiumSlotPts(
  cx: number,
  cy: number,
  length: number,
  width: number,
  segs = 14
): Pt2[] {
  const r = width / 2;
  const halfSpan = Math.max(0.1, length / 2 - r);
  const pts: Pt2[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI;
    pts.push([cx + Math.cos(a) * r, cy + halfSpan + Math.sin(a) * r]);
  }
  for (let i = 0; i <= segs; i++) {
    const a = Math.PI + (i / segs) * Math.PI;
    pts.push([cx + Math.cos(a) * r, cy - halfSpan + Math.sin(a) * r]);
  }
  return pts;
}

function gearRingPts(
  cx: number,
  cy: number,
  teeth: number,
  rRoot: number,
  rTip: number,
  toothRatio = 0.45
): Pt2[] {
  const pts: Pt2[] = [];
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a0 = i * step;
    const a1 = a0 + step * (0.5 - toothRatio * 0.5) * 0.72;
    const a2 = a0 + step * (0.5 - toothRatio * 0.5);
    const a3 = a0 + step * (0.5 + toothRatio * 0.5);
    const a4 = a0 + step * (1 - (0.5 - toothRatio * 0.5) * 0.72);
    pts.push([cx + Math.cos(a0) * rRoot, cy + Math.sin(a0) * rRoot]);
    pts.push([cx + Math.cos(a1) * rRoot, cy + Math.sin(a1) * rRoot]);
    pts.push([cx + Math.cos(a2) * rTip, cy + Math.sin(a2) * rTip]);
    pts.push([cx + Math.cos(a3) * rTip, cy + Math.sin(a3) * rTip]);
    pts.push([cx + Math.cos(a4) * rRoot, cy + Math.sin(a4) * rRoot]);
  }
  return pts;
}

function keywayBoreRing(rShaft: number, keyW: number, keyDepth: number): Pt2[] {
  const halfW = keyW * 0.5;
  const yInt = Math.sqrt(Math.max(1, rShaft * rShaft - halfW * halfW));
  const yTop = rShaft + keyDepth;
  const aLeft = Math.atan2(yInt, -halfW);
  const aRight = Math.atan2(yInt, halfW);
  const pts: Pt2[] = [
    [halfW, yInt],
    [halfW, yTop],
    [-halfW, yTop],
    [-halfW, yInt],
  ];
  const segs = 56;
  const aEnd = aRight + Math.PI * 2;
  for (let i = 1; i < segs; i++) {
    const a = aLeft + ((aEnd - aLeft) * i) / segs;
    pts.push([Math.cos(a) * rShaft, Math.sin(a) * rShaft]);
  }
  return orientRing(pts, true);
}

class ProceduralStlBuilder {
  private verts: Array<[number, number, number]> = [];
  private vertMap = new Map<string, number>();
  private tris: Array<[number, number, number]> = [];

  addVert(x: number, y: number, z: number): number {
    const k = `${Math.round(x * 10000) || 0},${Math.round(y * 10000) || 0},${Math.round(z * 10000) || 0}`;
    const ex = this.vertMap.get(k);
    if (ex !== undefined) return ex;
    const id = this.verts.length;
    this.verts.push([x, y, z]);
    this.vertMap.set(k, id);
    return id;
  }

  addTri(a: number, b: number, c: number): void {
    if (a === b || b === c || c === a) return;
    this.tris.push([a, b, c]);
  }

  addCap(outer: Pt2[], holes: Pt2[][], z: number, flip: boolean): void {
    const coords: number[] = [];
    const ids: number[] = [];
    const holeIndices: number[] = [];
    for (const [x, y] of outer) {
      coords.push(x, y);
      ids.push(this.addVert(x, y, z));
    }
    for (const h of holes) {
      holeIndices.push(ids.length);
      for (const [x, y] of h) {
        coords.push(x, y);
        ids.push(this.addVert(x, y, z));
      }
    }
    const t = earcut(coords, holeIndices.length ? holeIndices : undefined, 2);
    for (let i = 0; i < t.length; i += 3) {
      const a = ids[t[i]];
      const b = ids[t[i + 1]];
      const c = ids[t[i + 2]];
      if (flip) this.addTri(a, c, b);
      else this.addTri(a, b, c);
    }
  }

  addWall(ring: Pt2[], z0: number, z1: number): void {
    const n = ring.length;
    const bot = ring.map(([x, y]) => this.addVert(x, y, z0));
    const top = ring.map(([x, y]) => this.addVert(x, y, z1));
    for (let i = 0; i < n; i++) {
      const nxt = (i + 1) % n;
      this.addTri(bot[i], bot[nxt], top[nxt]);
      this.addTri(bot[i], top[nxt], top[i]);
    }
  }

  addNestedTiers(tiers: Array<{ z0: number; z1: number; solids: Solid2D[] }>): void {
    for (let k = 0; k < tiers.length; k++) {
      const cur = tiers[k];
      for (const s of cur.solids) {
        this.addWall(s.outer, cur.z0, cur.z1);
        for (const h of s.holes) this.addWall(h, cur.z0, cur.z1);
      }
      if (k === 0) {
        for (const s of cur.solids) this.addCap(s.outer, s.holes, cur.z0, true);
      }
      if (k === tiers.length - 1) {
        for (const s of cur.solids) this.addCap(s.outer, s.holes, cur.z1, false);
      } else {
        const next = tiers[k + 1];
        const curPaths = new Paths64();
        for (const s of cur.solids) {
          curPaths.push(toPath64(s.outer));
          for (const h of s.holes) curPaths.push(toPath64(h));
        }
        const nextPaths = new Paths64();
        for (const s of next.solids) {
          nextPaths.push(toPath64(s.outer));
          for (const h of s.holes) nextPaths.push(toPath64(h));
        }
        const upPaths = Clipper.Difference(curPaths, nextPaths, FillRule.NonZero);
        for (const s of collectSolidsFromPaths(upPaths)) {
          this.addCap(s.outer, s.holes, cur.z1, false);
        }
        const dnPaths = Clipper.Difference(nextPaths, curPaths, FillRule.NonZero);
        for (const s of collectSolidsFromPaths(dnPaths)) {
          this.addCap(s.outer, s.holes, cur.z1, true);
        }
      }
    }
  }

  toBinaryStl(headerText: string): ArrayBuffer {
    const triCount = this.tris.length;
    const buffer = new ArrayBuffer(84 + triCount * 50);
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const hdr = headerText.slice(0, 79);
    for (let i = 0; i < hdr.length; i++) bytes[i] = hdr.charCodeAt(i);
    view.setUint32(80, triCount, true);

    let offset = 84;
    for (let t = 0; t < triCount; t++) {
      const [i0, i1, i2] = this.tris[t];
      const a = this.verts[i0];
      const b = this.verts[i1];
      const c = this.verts[i2];
      const abx = b[0] - a[0];
      const aby = b[1] - a[1];
      const abz = b[2] - a[2];
      const acx = c[0] - a[0];
      const acy = c[1] - a[1];
      const acz = c[2] - a[2];
      let nx = aby * acz - abz * acy;
      let ny = abz * acx - abx * acz;
      let nz = abx * acy - aby * acx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;

      view.setFloat32(offset, nx, true);
      offset += 4;
      view.setFloat32(offset, ny, true);
      offset += 4;
      view.setFloat32(offset, nz, true);
      offset += 4;
      view.setFloat32(offset, a[0], true);
      offset += 4;
      view.setFloat32(offset, a[1], true);
      offset += 4;
      view.setFloat32(offset, a[2], true);
      offset += 4;
      view.setFloat32(offset, b[0], true);
      offset += 4;
      view.setFloat32(offset, b[1], true);
      offset += 4;
      view.setFloat32(offset, b[2], true);
      offset += 4;
      view.setFloat32(offset, c[0], true);
      offset += 4;
      view.setFloat32(offset, c[1], true);
      offset += 4;
      view.setFloat32(offset, c[2], true);
      offset += 4;
      view.setUint16(offset, 0, true);
      offset += 2;
    }
    return buffer;
  }
}

/**
 * Sample 1: Ornate 12-Lobe Scalloped Rosette Medallion Flange (~84.4 x 84.4 x 14 mm).
 * Features 1 scalloped outer perimeter + 6 radial bolt holes + 1 central bore (8 closed cut loops).
 */
export function buildSculptedMedallionStl(): ArrayBuffer {
  const centerBore = orientRing(circlePts(0, 0, 10.2, 96, true), true);
  const radialHoles: Pt2[][] = [];
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI * 2) / 6;
    radialHoles.push(
      orientRing(circlePts(Math.cos(a) * 26.2, Math.sin(a) * 26.2, 4.3, 48, true), true)
    );
  }
  const allFlangeHoles = [centerBore, ...radialHoles];

  const baseChamfer = orientRing(rosettePts(0, 0, 37.4, 3.3, 12, 360, 0), true);
  const tier1 = clipperSolids([baseChamfer], allFlangeHoles);

  const mainRosette = orientRing(rosettePts(0, 0, 38.6, 3.6, 12, 360, 0), true);
  const tier2 = clipperSolids([mainRosette], allFlangeHoles);

  const topBevelRosette = orientRing(rosettePts(0, 0, 37.2, 3.2, 12, 360, 0), true);
  const tier3 = clipperSolids([topBevelRosette], allFlangeHoles);

  const innerRosette = orientRing(rosettePts(0, 0, 31.8, 2.4, 12, 360, Math.PI / 12), true);
  const tier4 = clipperSolids([innerRosette], allFlangeHoles);

  const flutedCollar = orientRing(rosettePts(0, 0, 19.6, 1.1, 12, 240, 0), true);
  const tier5 = clipperSolids([flutedCollar], [centerBore]);

  const hubBoss = orientRing(circlePts(0, 0, 15.8, 144, true), true);
  const tier6 = clipperSolids([hubBoss], [centerBore]);

  const hubCrown = orientRing(circlePts(0, 0, 14.6, 144, true), true);
  const tier7 = clipperSolids([hubCrown], [centerBore]);

  const builder = new ProceduralStlBuilder();
  builder.addNestedTiers([
    { z0: 0.0, z1: 1.2, solids: tier1 },
    { z0: 1.2, z1: 5.8, solids: tier2 },
    { z0: 5.8, z1: 7.0, solids: tier3 },
    { z0: 7.0, z1: 9.4, solids: tier4 },
    { z0: 9.4, z1: 11.6, solids: tier5 },
    { z0: 11.6, z1: 13.2, solids: tier6 },
    { z0: 13.2, z1: 14.0, solids: tier7 },
  ]);
  return builder.toBinaryStl('FlatSolid Ornate Scalloped Rosette Medallion (mm)');
}

/**
 * Sample 2: Stepped Gusseted Mechanical Flange Bracket (92 x 64 x 18 mm)
 * with 4 corner M6 bolt holes, 2 stadium adjustment slots, central bearing bore, twin
 * stiffening gussets, and a 4-bolt actuator top collar.
 */
export function buildMountingBracketStl(): ArrayBuffer {
  const centerBore = orientRing(circlePts(0, 0, 11, 64, true), true);
  const baseOuter = orientRing(roundedRectPts(0, 0, 92, 64, 9, 14), true);
  const cornerHoles = [
    [-36, -22],
    [36, -22],
    [36, 22],
    [-36, 22],
  ].map(([x, y]) => orientRing(circlePts(x, y, 3.2, 32, true), true));
  const sideSlots = [
    orientRing(stadiumSlotPts(-36, 0, 18, 6.2, 14), true),
    orientRing(stadiumSlotPts(36, 0, 18, 6.2, 14), true),
  ];

  const tier1Solids = clipperSolids([baseOuter], [centerBore, ...cornerHoles, ...sideSlots]);

  const housingCircle = orientRing(circlePts(0, 0, 22.8, 64, true), true);
  const leftGusset = orientRing(
    [
      [-16, -9.5],
      [-31, -4.0],
      [-31, 4.0],
      [-16, 9.5],
    ],
    true
  );
  const rightGusset = orientRing(
    [
      [16, -9.5],
      [31, -4.0],
      [31, 4.0],
      [16, 9.5],
    ],
    true
  );
  const frontRib = orientRing(roundedRectPts(0, -22, 11, 13, 2.5, 8), true);
  const backRib = orientRing(roundedRectPts(0, 22, 11, 13, 2.5, 8), true);
  const tier2Solids = clipperSolids(
    [housingCircle, leftGusset, rightGusset, frontRib, backRib],
    [centerBore]
  );

  const topFlange = orientRing(circlePts(0, 0, 19.6, 64, true), true);
  const boltHoles = [0, 1, 2, 3].map((i) => {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    return orientRing(circlePts(Math.cos(a) * 15.3, Math.sin(a) * 15.3, 1.9, 24, true), true);
  });
  const tier3Solids = clipperSolids([topFlange], [centerBore, ...boltHoles]);
  const topLip = orientRing(circlePts(0, 0, 18.6, 64, true), true);
  const tier4Solids = clipperSolids([topLip], [centerBore, ...boltHoles]);

  const builder = new ProceduralStlBuilder();
  builder.addNestedTiers([
    { z0: 0, z1: 6, solids: tier1Solids },
    { z0: 6, z1: 12.5, solids: tier2Solids },
    { z0: 12.5, z1: 17.0, solids: tier3Solids },
    { z0: 17.0, z1: 18.0, solids: tier4Solids },
  ]);
  return builder.toBinaryStl('FlatSolid Procedural Gusseted Bracket (mm)');
}

/**
 * Sample 3: Multi-Tier Stepped Cam & 24-Tooth Timing Pulley (~77.2 x 77.2 x 14 mm)
 * with central keyed shaft bore, 5 radial lightening cutouts, eccentric cam lobe, and top collar.
 */
export function buildPrecisionGearStl(): ArrayBuffer {
  const keywayBore = orientRing(keywayBoreRing(8.4, 4.4, 2.6), true);

  const camBase = orientRing(circlePts(0, 0, 17.2, 64, true), true);
  const camNose = orientRing(circlePts(0, 17.2, 8.6, 48, true), true);
  const camBridge = orientRing(
    [
      [-15.8, 2.0],
      [-8.4, 18.0],
      [8.4, 18.0],
      [15.8, 2.0],
    ],
    true
  );
  const camReliefHole = orientRing(circlePts(0, 18.8, 2.8, 32, true), true);
  const tier2Solids = clipperSolids([camBase, camNose, camBridge], [keywayBore, camReliefHole]);

  const webCutouts: Pt2[][] = [];
  for (let k = 0; k < 6; k++) {
    if (k === 1) continue;
    const aStart = (k * Math.PI * 2) / 6 + 0.24;
    const aEnd = ((k + 1) * Math.PI * 2) / 6 - 0.24;
    const pts: Pt2[] = [];
    const segs = 14;
    for (let i = 0; i <= segs; i++) {
      const a = aStart + ((aEnd - aStart) * i) / segs;
      pts.push([Math.cos(a) * 28.6, Math.sin(a) * 28.6]);
    }
    for (let i = segs; i >= 0; i--) {
      const a = aStart + ((aEnd - aStart) * i) / segs;
      pts.push([Math.cos(a) * 20.4, Math.sin(a) * 20.4]);
    }
    webCutouts.push(orientRing(pts, true));
  }

  const pulleyWheel = orientRing(gearRingPts(0, 0, 24, 34.4, 38.6, 0.46), true);
  const tier1Solids = clipperSolids(
    [pulleyWheel],
    [keywayBore, camReliefHole, ...webCutouts]
  );

  const hubCollar = orientRing(circlePts(0, 0, 13.6, 64, true), true);
  const tier3Solids = clipperSolids([hubCollar], [keywayBore]);

  const builder = new ProceduralStlBuilder();
  builder.addNestedTiers([
    { z0: 0.0, z1: 4.8, solids: tier1Solids },
    { z0: 4.8, z1: 9.6, solids: tier2Solids },
    { z0: 9.6, z1: 14.0, solids: tier3Solids },
  ]);
  return builder.toBinaryStl('FlatSolid Stepped Cam & Timing Pulley (mm)');
}

/**
 * Builds a high-poly watertight torus Binary STL in memory (`majorSegs * minorSegs * 2` triangles,
 * default `320 * 320 * 2 = 204,800` triangles, `80 x 80 x 24 mm`) for testing and benchmarking
 * automatic >200k-triangle raster silhouette fallback (produces 1 outer + 1 hole loop from `+z`).
 */
export function buildHighPolyTorusStl(
  majorSegs = 320,
  minorSegs = 320,
  majorRadiusMm = 28,
  minorRadiusMm = 12
): ArrayBuffer {
  const triCount = majorSegs * minorSegs * 2;
  const buffer = new ArrayBuffer(84 + triCount * 50);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const hdr = 'FlatSolid High-Poly Watertight Torus Benchmark (mm)';
  for (let i = 0; i < hdr.length; i++) bytes[i] = hdr.charCodeAt(i);
  view.setUint32(80, triCount, true);

  const cosU = new Float64Array(majorSegs);
  const sinU = new Float64Array(majorSegs);
  for (let i = 0; i < majorSegs; i++) {
    const u = (i / majorSegs) * Math.PI * 2;
    cosU[i] = Math.cos(u);
    sinU[i] = Math.sin(u);
  }

  const cosV = new Float64Array(minorSegs);
  const sinV = new Float64Array(minorSegs);
  for (let j = 0; j < minorSegs; j++) {
    const v = (j / minorSegs) * Math.PI * 2;
    cosV[j] = Math.cos(v);
    sinV[j] = Math.sin(v);
  }

  let offset = 84;
  const writeTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number
  ) => {
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;

    view.setFloat32(offset, nx, true);
    view.setFloat32(offset + 4, ny, true);
    view.setFloat32(offset + 8, nz, true);
    view.setFloat32(offset + 12, ax, true);
    view.setFloat32(offset + 16, ay, true);
    view.setFloat32(offset + 20, az, true);
    view.setFloat32(offset + 24, bx, true);
    view.setFloat32(offset + 28, by, true);
    view.setFloat32(offset + 32, bz, true);
    view.setFloat32(offset + 36, cx, true);
    view.setFloat32(offset + 40, cy, true);
    view.setFloat32(offset + 44, cz, true);
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  };

  for (let i = 0; i < majorSegs; i++) {
    const iNext = (i + 1) % majorSegs;
    const cU0 = cosU[i];
    const sU0 = sinU[i];
    const cU1 = cosU[iNext];
    const sU1 = sinU[iNext];

    for (let j = 0; j < minorSegs; j++) {
      const jNext = (j + 1) % minorSegs;
      const r0 = majorRadiusMm + minorRadiusMm * cosV[j];
      const z0 = minorRadiusMm + minorRadiusMm * sinV[j];
      const r1 = majorRadiusMm + minorRadiusMm * cosV[jNext];
      const z1 = minorRadiusMm + minorRadiusMm * sinV[jNext];

      const p00x = r0 * cU0;
      const p00y = r0 * sU0;
      const p10x = r0 * cU1;
      const p10y = r0 * sU1;
      const p11x = r1 * cU1;
      const p11y = r1 * sU1;
      const p01x = r1 * cU0;
      const p01y = r1 * sU0;

      // Outward CCW winding on torus surface
      writeTri(p00x, p00y, z0, p10x, p10y, z0, p11x, p11y, z1);
      writeTri(p00x, p00y, z0, p11x, p11y, z1, p01x, p01y, z1);
    }
  }

  return buffer;
}

const proceduralCache = new Map<StlSampleId, ArrayBuffer>();

/**
 * Generates any of the 3 curated CAD STL samples procedurally in-memory (< 15 ms).
 * Returns a fresh copy or cached `ArrayBuffer` (safe to transfer after `.slice(0)`).
 */
export function generateProceduralStlSample(sampleId: StlSampleId): ArrayBuffer {
  const cached = proceduralCache.get(sampleId);
  if (cached) return cached.slice(0);

  let buf: ArrayBuffer;
  switch (sampleId) {
    case 'mounting-bracket':
      buf = buildMountingBracketStl();
      break;
    case 'precision-gear':
      buf = buildPrecisionGearStl();
      break;
    case 'sculpted-medallion':
      buf = buildSculptedMedallionStl();
      break;
    default: {
      const exhaustive: never = sampleId;
      throw new Error(`Unknown procedural STL sample id: ${String(exhaustive)}`);
    }
  }

  proceduralCache.set(sampleId, buf);
  return buf.slice(0);
}
