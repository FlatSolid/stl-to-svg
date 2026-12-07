import { describe, expect, it } from 'vitest';
import {
  buildHighPolyTorusStl,
  CANONICAL_AXES,
  DEFAULT_HIGH_POLY_THRESHOLD,
  detectStlFormat,
  encodeAsciiStlFromSoup,
  encodeBinaryStlFromSoup,
  extractExactSilhouette,
  extractFeatureEdges,
  extractHighPolyRasterSilhouette,
  generateProceduralStlSample,
  normalizeProjectionAxis,
  parseStlToPositions,
  projectStlBufferToSvg,
  projectTriangleSoupToSvg,
  signedArea,
  STL_SAMPLE_CATALOG,
  suggestBestSlicePercent,
} from '../src/index.js';

/** Builds an axis-aligned watertight box triangle soup [x0..x1] x [y0..y1] x [z0..z1] with outward CCW normals. */
function makeBoxSoup(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number
): Float32Array {
  const tris: number[] = [];
  const quad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number]
  ) => {
    tris.push(...a, ...b, ...c, ...a, ...c, ...d);
  };
  // +Z top
  quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
  // -Z bottom
  quad([x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]);
  // -Y front
  quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  // +Y back
  quad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]);
  // +X right
  quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
  // -X left
  quad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]);
  return new Float32Array(tris);
}

/** Concatenates multiple Float32Array soups. */
function concatSoups(...soups: Float32Array[]): Float32Array {
  const total = soups.reduce((acc, s) => acc + s.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const s of soups) {
    out.set(s, off);
    off += s.length;
  }
  return out;
}

/** Builds a watertight 60 x 40 x 15 mm rectangular frame with a 20 x 10 mm central through-hole. */
function makeHollowFrameSoup(): Float32Array {
  // 4 solid wall slabs surrounding the [x: -10..10, y: -5..5] through-hole inside [-30..30] x [-20..20] x [0..15]
  return concatSoups(
    makeBoxSoup(-30, -20, 0, -10, 20, 15), // left bar
    makeBoxSoup(10, -20, 0, 30, 20, 15), // right bar
    makeBoxSoup(-10, -20, 0, 10, -5, 15), // bottom bar
    makeBoxSoup(-10, 5, 0, 10, 20, 15) // top bar
  );
}

describe('STL Parsing (Binary, ASCII, pooled Node Buffers)', () => {
  it('detects Binary STL even when the 80-byte header starts with "solid "', () => {
    const box = makeBoxSoup(0, 0, 0, 60, 40, 15);
    const binaryBuf = encodeBinaryStlFromSoup(box, 'solid misleading_binary_header');
    expect(detectStlFormat(binaryBuf)).toBe('binary');

    const parsed = parseStlToPositions(binaryBuf);
    expect(parsed.inputFormat).toBe('binary');
    expect(parsed.triangleCount).toBe(12);
    expect(parsed.sizeXMm).toBeCloseTo(60, 3);
    expect(parsed.sizeYMm).toBeCloseTo(40, 3);
    expect(parsed.sizeZMm).toBeCloseTo(15, 3);
  });

  it('parses ASCII STL and produces identical 1:1 mm SVG dimensions as Binary STL', () => {
    const bracketBin = generateProceduralStlSample('mounting-bracket');
    const parsedBin = parseStlToPositions(bracketBin, { centerAndGround: false });
    const bracketAscii = encodeAsciiStlFromSoup(parsedBin.positions, 'mounting_bracket');

    expect(detectStlFormat(bracketBin)).toBe('binary');
    expect(detectStlFormat(bracketAscii)).toBe('ascii');

    const resBin = projectStlBufferToSvg(bracketBin, { mode: 'silhouette', axis: '+z' });
    const resAscii = projectStlBufferToSvg(bracketAscii, { mode: 'silhouette', axis: '+z' });

    expect(resBin.inputFormat).toBe('binary');
    expect(resAscii.inputFormat).toBe('ascii');
    expect(resAscii.widthMm).toBeCloseTo(resBin.widthMm, 2);
    expect(resAscii.heightMm).toBeCloseTo(resBin.heightMm, 2);
    expect(resAscii.closedPaths).toBe(resBin.closedPaths);
    expect(resAscii.outerLoops).toBe(resBin.outerLoops);
    expect(resAscii.holeLoops).toBe(resBin.holeLoops);
  });

  it('handles pooled Node.js Buffer slices with non-zero byteOffset', () => {
    const box = makeBoxSoup(10, 20, 5, 70, 60, 20);
    const rawBuf = new Uint8Array(encodeBinaryStlFromSoup(box, 'pooled-buffer-test'));

    // Place STL inside a larger Node Buffer at byteOffset = 96
    const pool = Buffer.alloc(rawBuf.byteLength + 256, 0xaa);
    pool.set(rawBuf, 96);
    const sliced = pool.subarray(96, 96 + rawBuf.byteLength);
    expect(sliced.byteOffset).toBe(96);

    const res = projectStlBufferToSvg(sliced, { mode: 'silhouette', axis: '+z', paddingMm: 0 });
    expect(res.inputFormat).toBe('binary');
    expect(res.widthMm).toBeCloseTo(60, 2);
    expect(res.heightMm).toBeCloseTo(40, 2);
    expect(res.svgMarkup).toContain('width="60mm" height="40mm" viewBox="0 0 60 40"');
  });

  it('throws clear errors on empty or corrupted STL inputs', () => {
    expect(() => parseStlToPositions(new ArrayBuffer(8))).toThrow(/too small/i);
    expect(() => parseStlToPositions(new TextEncoder().encode('not an stl file at all'))).toThrow(
      /unrecognized|corrupted/i
    );
  });
});

describe('Exact 1:1 mm Orthographic Projection across all 6 axes', () => {
  it('normalizes all 6 signed axes and CAD view aliases', () => {
    expect(CANONICAL_AXES).toEqual(['+z', '-z', '+x', '-x', '+y', '-y']);
    expect(normalizeProjectionAxis('top')).toBe('+z');
    expect(normalizeProjectionAxis('bottom')).toBe('-z');
    expect(normalizeProjectionAxis('front')).toBe('-y');
    expect(normalizeProjectionAxis('back')).toBe('+y');
    expect(normalizeProjectionAxis('side')).toBe('+x');
    expect(normalizeProjectionAxis('right')).toBe('+x');
    expect(normalizeProjectionAxis('left')).toBe('-x');
  });

  it('projects a 60 x 40 x 15 mm box with exact 1:1 mm dimensions on all 6 axes', () => {
    const box = makeBoxSoup(-30, -20, 0, 30, 20, 15);
    const expected: Record<string, [number, number]> = {
      '+z': [60, 40],
      '-z': [60, 40],
      '-y': [60, 15],
      '+y': [60, 15],
      '+x': [40, 15],
      '-x': [40, 15],
    };

    for (const axis of CANONICAL_AXES) {
      const res = projectTriangleSoupToSvg(box, {
        mode: 'silhouette',
        axis,
        paddingMm: 2,
      });
      const [expW, expH] = expected[axis];
      expect(res.axis).toBe(axis);
      expect(res.widthMm).toBeCloseTo(expW, 2);
      expect(res.heightMm).toBeCloseTo(expH, 2);
      expect(res.svgWidthMm).toBeCloseTo(expW + 4, 2);
      expect(res.svgHeightMm).toBeCloseTo(expH + 4, 2);
      expect(res.closedPaths).toBe(1);
      expect(res.outerLoops).toBe(1);
      expect(res.holeLoops).toBe(0);
      expect(res.brokenSegments).toBe(0);
      expect(res.svgMarkup).toContain(`width="${expW + 4}mm" height="${expH + 4}mm"`);
    }
  });

  it('extracts watertight closed outer + interior hole loops with correct winding', () => {
    const frame = makeHollowFrameSoup();
    const res = projectTriangleSoupToSvg(frame, { mode: 'silhouette', axis: '+z' });

    expect(res.widthMm).toBeCloseTo(60, 2);
    expect(res.heightMm).toBeCloseTo(40, 2);
    expect(res.closedPaths).toBe(2);
    expect(res.outerLoops).toBe(1);
    expect(res.holeLoops).toBe(1);
    expect(res.brokenSegments).toBe(0);
    expect(res.svgMarkup).toContain('fill-rule="evenodd"');

    const areas = res.closedLoops.map((l) => signedArea(l)).sort((a, b) => b - a);
    expect(areas[0]).toBeCloseTo(2400, 0); // 60 * 40 outer CCW (+)
    expect(areas[1]).toBeCloseTo(-200, 0); // 20 * 10 hole CW (-)
  });

  it('projects all 3 procedural CAD samples with exact mm bounds and interior cut holes', () => {
    expect(STL_SAMPLE_CATALOG).toHaveLength(3);

    const bracket = projectStlBufferToSvg(generateProceduralStlSample('mounting-bracket'), {
      mode: 'silhouette',
      axis: '+z',
    });
    expect(bracket.widthMm).toBeCloseTo(92, 1);
    expect(bracket.heightMm).toBeCloseTo(64, 1);
    expect(bracket.outerLoops).toBe(1);
    expect(bracket.holeLoops).toBe(7); // center bore + 4 M6 corner holes + 2 stadium slots
    expect(bracket.closedPaths).toBe(8);

    const medallion = projectStlBufferToSvg(generateProceduralStlSample('sculpted-medallion'), {
      mode: 'silhouette',
      axis: '+z',
    });
    expect(medallion.widthMm).toBeCloseTo(84.4, 0);
    expect(medallion.heightMm).toBeCloseTo(84.4, 0);
    expect(medallion.outerLoops).toBe(1);
    expect(medallion.holeLoops).toBe(7); // center bore + 6 radial bolt holes
    expect(medallion.closedPaths).toBe(8);

    const gear = projectStlBufferToSvg(generateProceduralStlSample('precision-gear'), {
      mode: 'silhouette',
      axis: '+z',
    });
    expect(gear.widthMm).toBeCloseTo(77.2, 0);
    expect(gear.heightMm).toBeCloseTo(77.2, 0);
    expect(gear.outerLoops).toBe(1);
    expect(gear.holeLoops).toBe(7); // keyed bore + 5 radial windows + 1 cam relief hole
    expect(gear.closedPaths).toBe(8);
  });

  it('maintains exact symmetry across all 6 orthographic axes on sculpted-medallion', () => {
    const medallion = generateProceduralStlSample('sculpted-medallion');
    const top = projectStlBufferToSvg(medallion, { mode: 'silhouette', axis: '+z' });
    const bottom = projectStlBufferToSvg(medallion, { mode: 'silhouette', axis: '-z' });

    expect(top.outerLoops).toBe(1);
    expect(top.holeLoops).toBe(7);
    expect(bottom.outerLoops).toBe(1);
    expect(bottom.holeLoops).toBe(7);

    const topArea = top.closedLoops.reduce((a, l) => a + signedArea(l), 0);
    const botArea = bottom.closedLoops.reduce((a, l) => a + signedArea(l), 0);
    expect(Math.abs(topArea - botArea)).toBeLessThan(1.0);

    for (const sideAxis of ['+x', '-x', '+y', '-y'] as const) {
      const side = projectStlBufferToSvg(medallion, { mode: 'silhouette', axis: sideAxis });
      expect(side.outerLoops).toBe(1);
      expect(side.holeLoops).toBe(0);
      expect(side.widthMm).toBeCloseTo(84.4, 0);
      expect(side.heightMm).toBeCloseTo(14.0, 1);
    }
  });

  it('projects single-sided inverted shells when onlyFrontFacing is false', () => {
    // Single downward-facing quad (normal = -Z) at Z = 5 spanning [0..30] x [0..20]
    const invertedQuad = new Float32Array([
      0, 0, 5, 0, 20, 5, 30, 20, 5,
      0, 0, 5, 30, 20, 5, 30, 0, 5,
    ]);
    const frontOnly = projectTriangleSoupToSvg(invertedQuad, {
      mode: 'silhouette',
      axis: '+z',
      onlyFrontFacing: true,
    });
    expect(frontOnly.closedPaths).toBe(0);

    const doubleSided = projectTriangleSoupToSvg(invertedQuad, {
      mode: 'silhouette',
      axis: '+z',
      onlyFrontFacing: false,
    });
    expect(doubleSided.closedPaths).toBe(1);
    expect(doubleSided.widthMm).toBeCloseTo(30, 2);
    expect(doubleSided.heightMm).toBeCloseTo(20, 2);
  });

  it('supports SVG styling presets and smooth cubic Bezier curves', () => {
    const medallion = generateProceduralStlSample('sculpted-medallion');
    const cricut = projectStlBufferToSvg(medallion, {
      mode: 'silhouette',
      preset: 'cricut-fill',
      smoothCurves: true,
    });
    expect(cricut.svgMarkup).toContain('fill="#0F172A"');
    expect(cricut.svgMarkup).toContain('stroke="none"');
    expect(cricut.svgMarkup).toMatch(/C-?\d/);

    const blueprint = projectStlBufferToSvg(medallion, {
      mode: 'hlr',
      preset: 'blueprint',
    });
    expect(blueprint.svgMarkup).toContain('id="cut-contours"');
    expect(blueprint.svgMarkup).toContain('id="feature-lines"');
    expect(blueprint.svgMarkup).toContain('#1D4ED8');
  });
});

describe('Hidden Line Removal (HLR) vs Feature Edges', () => {
  it('occludes edges hidden behind a closer front-facing plate in HLR while preserving them in feature-edges', () => {
    // Upper occluder plate at Z = 10..12 covering X in [-20..20], Y in [-20..20]
    const topPlate = makeBoxSoup(-20, -20, 10, 20, 20, 12);
    // Lower plate at Z = 0..2 spanning X in [-10..35], Y in [-10..10]
    // Portion X in [-10..20] is strictly behind topPlate from +Z; X in [20..35] is visible!
    const bottomPlate = makeBoxSoup(-10, -10, 0, 35, 10, 2);
    const assembly = concatSoups(topPlate, bottomPlate);

    const hlrChains = extractFeatureEdges(assembly, '+z', 'hlr', 32);
    const featureChains = extractFeatureEdges(assembly, '+z', 'feature-edges', 32);

    expect(hlrChains.length).toBeGreaterThan(0);
    expect(featureChains.length).toBeGreaterThan(0);

    // Helper: checks whether any segment midpoint lies inside the occluded interior of bottomPlate's horizontal edge at y=±10, x in [-8..17]
    const hasOccludedBottomEdgeSample = (chains: Array<Array<[number, number]>>) => {
      for (const chain of chains) {
        for (let i = 0; i < chain.length - 1; i++) {
          const [x1, y1] = chain[i];
          const [x2, y2] = chain[i + 1];
          const mx = (x1 + x2) * 0.5;
          const my = (y1 + y2) * 0.5;
          if (mx > -8 && mx < 17 && (Math.abs(my - 10) < 0.25 || Math.abs(my + 10) < 0.25)) {
            return true;
          }
        }
      }
      return false;
    };

    // Helper: checks whether the protruding visible edge of bottomPlate at x in [22..34], y=±10 is preserved
    const hasVisibleProtrusionSample = (chains: Array<Array<[number, number]>>) => {
      for (const chain of chains) {
        for (let i = 0; i < chain.length - 1; i++) {
          const [x1, y1] = chain[i];
          const [x2, y2] = chain[i + 1];
          const mx = (x1 + x2) * 0.5;
          const my = (y1 + y2) * 0.5;
          if (mx > 22 && mx < 34 && (Math.abs(my - 10) < 0.25 || Math.abs(my + 10) < 0.25)) {
            return true;
          }
        }
      }
      return false;
    };

    expect(hasOccludedBottomEdgeSample(featureChains)).toBe(true);
    expect(hasOccludedBottomEdgeSample(hlrChains)).toBe(false);
    expect(hasVisibleProtrusionSample(hlrChains)).toBe(true);
  });

  it('produces fewer/cleaner visible segments in HLR than all crease feature-edges on CAD bracket from -z', () => {
    const bracket = generateProceduralStlSample('mounting-bracket');
    // From -z (underside), the flat bottom baseplate occludes the upper gussets & stepped bearing collar!
    const hlrBottom = projectStlBufferToSvg(bracket, {
      mode: 'hlr',
      axis: '-z',
      includeSilhouette: false,
    });
    const edgesBottom = projectStlBufferToSvg(bracket, {
      mode: 'feature-edges',
      axis: '-z',
      includeSilhouette: false,
    });

    expect(hlrBottom.featureSegments).toBeGreaterThan(0);
    expect(edgesBottom.featureSegments).toBeGreaterThan(0);
    expect(hlrBottom.totalVertices).toBeLessThan(edgesBottom.totalVertices);
    expect(hlrBottom.closedPaths).toBe(0);
  });
});

describe('Z-Slice cross-section mode', () => {
  it('extracts distinct 1:1 mm cross-section tiers across the Precision Gear height', () => {
    const gear = generateProceduralStlSample('precision-gear');
    const parsed = parseStlToPositions(gear);
    const suggested = suggestBestSlicePercent(parsed.positions, 0, parsed.sizeZMm);
    expect(suggested).toBeGreaterThanOrEqual(10);
    expect(suggested).toBeLessThanOrEqual(90);

    // Tier 1 (Z = 0..4.8 mm): 24-tooth pulley wheel + 7 holes = 8 closed loops
    const pulleySlice = projectTriangleSoupToSvg(parsed.positions, {
      mode: 'z-slice',
      slicePercent: 18,
    });
    expect(pulleySlice.closedPaths).toBe(8);
    expect(pulleySlice.brokenSegments).toBe(0);

    // Tier 2 (Z = 4.8..9.6 mm): eccentric cam lobe + keyed bore + relief hole = 3 closed loops
    const camSlice = projectTriangleSoupToSvg(parsed.positions, {
      mode: 'z-slice',
      slicePercent: 52,
    });
    expect(camSlice.closedPaths).toBe(3);
    expect(camSlice.brokenSegments).toBe(0);

    // Tier 3 (Z = 9.6..14.0 mm): cylindrical hub collar + keyed bore = 2 closed loops
    const hubSlice = projectTriangleSoupToSvg(parsed.positions, {
      mode: 'z-slice',
      slicePercent: 85,
    });
    expect(hubSlice.closedPaths).toBe(2);
    expect(hubSlice.brokenSegments).toBe(0);

    // Explicit sliceZMm override matches Tier 2 cam cross-section
    const explicitSlice = projectTriangleSoupToSvg(parsed.positions, {
      mode: 'z-slice',
      sliceZMm: 7.2,
    });
    expect(explicitSlice.sliceZMm).toBeCloseTo(7.2, 3);
    expect(explicitSlice.closedPaths).toBe(3);
  });
});

describe('Automatic High-Poly (>200k tris) Raster Silhouette Fallback', () => {
  it('automatically triggers offscreen CPU raster silhouette above 200,000 triangles with exact 1:1 mm loops', () => {
    expect(DEFAULT_HIGH_POLY_THRESHOLD).toBe(200_000);

    // 320 x 320 x 2 = 204,800 triangles watertight torus (80 x 80 x 24 mm)
    const highPolyStl = buildHighPolyTorusStl(320, 320, 28, 12);
    const resTop = projectStlBufferToSvg(highPolyStl, {
      mode: 'silhouette',
      axis: '+z',
    });

    expect(resTop.triangleCount).toBe(204_800);
    expect(resTop.usedRasterFallback).toBe(true);
    expect(resTop.closedPaths).toBe(2); // outer circle + inner torus hole
    expect(resTop.outerLoops).toBe(1);
    expect(resTop.holeLoops).toBe(1);
    expect(resTop.brokenSegments).toBe(0);
    expect(resTop.widthMm).toBeCloseTo(80, 0);
    expect(resTop.heightMm).toBeCloseTo(80, 0);

    // Side/Front view of the same >200k torus should be ~80 x 24 mm with 1 closed outer loop
    const resFront = projectStlBufferToSvg(highPolyStl, {
      mode: 'hlr',
      axis: '-y',
    });
    expect(resFront.usedRasterFallback).toBe(true);
    expect(resFront.closedPaths).toBe(1);
    expect(resFront.widthMm).toBeCloseTo(80, 0);
    expect(resFront.heightMm).toBeCloseTo(24, 0);
    expect(resFront.warnings.length).toBeGreaterThan(0);
  });

  it('exposes direct extractExactSilhouette and extractHighPolyRasterSilhouette APIs and custom highPolyThreshold', () => {
    const frame = makeHollowFrameSoup();
    const exactLoops = extractExactSilhouette(frame, '+z', true, 0.02);
    const rasterLoops = extractHighPolyRasterSilhouette(frame, '+z', true, 512);

    expect(exactLoops).toHaveLength(2);
    expect(rasterLoops).toHaveLength(2);
    expect(rasterLoops.filter((l) => signedArea(l) > 0)).toHaveLength(1);
    expect(rasterLoops.filter((l) => signedArea(l) < 0)).toHaveLength(1);

    const forcedRaster = projectStlBufferToSvg(generateProceduralStlSample('mounting-bracket'), {
      mode: 'silhouette',
      axis: '+z',
      highPolyThreshold: 500,
      rasterResolution: 512,
    });
    expect(forcedRaster.usedRasterFallback).toBe(true);
    expect(forcedRaster.closedPaths).toBe(8);
    expect(forcedRaster.widthMm).toBeCloseTo(92, 0);
    expect(forcedRaster.heightMm).toBeCloseTo(64, 0);
  });
});
