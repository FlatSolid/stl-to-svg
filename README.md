# `@flatsolid/stl-to-svg`

**Zero-Three.js browser & Node.js STL-to-SVG orthographic projection engine — exact 1:1 mm laser-cutting silhouettes (outer + holes), Hidden Line Removal (HLR) blueprints, sharp feature edges, Z-slicing, and automatic >200k-triangle raster fallback. MIT licensed.**

[![License: MIT](https://img.shields.io/badge/license-MIT-10b981?style=flat-square)](./LICENSE)
[![npm](https://img.shields.io/badge/npm-@flatsolid%2Fstl--to--svg-cb3837?style=flat-square)](https://www.npmjs.com/package/@flatsolid/stl-to-svg)
[![Zero Three.js](https://img.shields.io/badge/three.js-0%20deps-0ea5e9?style=flat-square)](./package.json)

- **Try it live (no install):** [svgtostl.org/stl-to-svg](https://svgtostl.org/stl-to-svg)
- **Standalone package demo:** [flatsolid.github.io/stl-to-svg](https://flatsolid.github.io/stl-to-svg/)

---

## Why `@flatsolid/stl-to-svg`?

Laser cutters (LightBurn, Glowforge), CNC routers, Cricut plotters, and CAD documentation tools need **true 1:1 millimeter closed vector contours** (`width="...mm" height="...mm"` with `fill-rule="evenodd"` outer + interior hole loops) — not unscaled WebGL screenshots or broken soup edges.

`@flatsolid/stl-to-svg` computes deterministic 1:1 mm vector SVGs 100% locally in pure TypeScript with **zero Three.js and zero DOM dependencies**:

1. **Pure-TS Binary & Streaming ASCII STL Parser:**
   - Accepts `ArrayBuffer`, `Uint8Array`, `DataView`, or Node.js `Buffer` (including pooled views with non-zero `byteOffset`).
   - Definitive Binary vs. ASCII detection (never fooled by Binary STLs whose 80-byte header starts with `"solid"`).
2. **Exact 1:1 mm Laser Silhouettes (`silhouette`):**
   - Uses Green's theorem boundary edge cancellation + elementary simple-cycle decomposition + integer-precision `clipper2-js` Positive boolean union to emit 100% closed CCW outer rings and CW interior holes (`0` open segments, exact mm extents).
3. **Hidden Line Removal (`hlr`) & Crease Feature Edges (`feature-edges`):**
   - Extracts dihedral creases, silhouette rims, and open boundary edges across all **6 right-handed orthographic axes** (`+z`, `-z`, `+x`, `-x`, `+y`, `-y`, plus CAD aliases `top`, `bottom`, `front`, `back`, `side`, `right`, `left`).
   - In `hlr` mode, a 2D spatial acceleration grid of front-facing occluder triangles culls hidden back edges and clips partially occluded segments into clean engineering blueprints.
4. **Z-Height Cross-Section Slicer (`z-slice`) & Automatic High-Poly Fallback (`>200k` tris):**
   - Slices watertight STL meshes at any Z percentage or explicit millimeter height (`sliceZMm`).
   - Meshes exceeding **200,000 triangles** automatically switch to an offscreen pure-CPU triangle rasterizer + directed 16-case Marching Squares + Chaikin smoothing extractor that runs identically in Node.js and Web Workers.

---

## Benchmarks

Measured locally on Node.js v22 against the built `dist/index.mjs` bundle (`npm run bench`, Apple Silicon):

| Model | Triangles | Mode (Axis) | Engine | Closed Loops | Feature Lines | Exact 1:1 Dimensions | SVG Size | Time |
| :--- | ---: | :--- | :--- | :--- | ---: | :--- | ---: | ---: |
| **Mounting Bracket** | 3,096 | `silhouette (+z)` | Exact Clipper2 | 8 (1 outer, 7 holes) | 0 | 92.00 x 64.00 mm | 4.3 KB (4,429 B) | 3.7 ms |
| **Mounting Bracket** | 3,096 | `hlr (+z)` | Exact Clipper2 | 8 (1 outer, 7 holes) | 15 | 92.00 x 64.00 mm | 12.9 KB (13,235 B) | 11.5 ms |
| **Mounting Bracket** | 3,096 | `feature-edges (-y)` | Exact Clipper2 | 1 (1 outer, 0 holes) | 12 | 92.00 x 18.00 mm | 1.5 KB (1,559 B) | 7.4 ms |
| **Precision Gear** | 2,336 | `silhouette (+z)` | Exact Clipper2 | 8 (1 outer, 7 holes) | 0 | 77.01 x 77.01 mm | 4.4 KB (4,542 B) | 3.4 ms |
| **Precision Gear** | 2,336 | `hlr (+z)` | Exact Clipper2 | 8 (1 outer, 7 holes) | 10 | 77.01 x 77.01 mm | 10.8 KB (11,103 B) | 8.5 ms |
| **Precision Gear** | 2,336 | `feature-edges (+z)` | Exact Clipper2 | 8 (1 outer, 7 holes) | 10 | 77.01 x 77.01 mm | 10.8 KB (11,083 B) | 6.4 ms |
| **Sculpted Medallion** | 12,312 | `silhouette (+z)` | Exact Clipper2 | 8 (1 outer, 7 holes) | 0 | 84.40 x 84.40 mm | 8.8 KB (9,051 B) | 7.7 ms |
| **Sculpted Medallion** | 12,312 | `hlr (+z)` | Exact Clipper2 | 8 (1 outer, 7 holes) | 13 | 84.40 x 84.40 mm | 29.0 KB (29,684 B) | 36.6 ms |
| **Sculpted Medallion** | 12,312 | `feature-edges (+z)` | Exact Clipper2 | 8 (1 outer, 7 holes) | 14 | 84.40 x 84.40 mm | 32.8 KB (33,587 B) | 20.3 ms |
| **High-Poly Torus (>200k)** | 204,800 | `silhouette (+z)` | Raster MS | 2 (1 outer, 1 hole) | 0 | 80.00 x 80.00 mm | 2.5 KB (2,533 B) | 63.8 ms |

---

## Installation

```bash
npm install @flatsolid/stl-to-svg
```

Runtime dependencies are strictly minimal and commercially permissive: `clipper2-js` (Boost Software License 1.0) and `earcut` (ISC, used by built-in procedural STL sample generators). **Zero `three` dependency.**

---

## Quickstart

### ESM (Node.js & Browser)

```ts
import fs from 'node:fs/promises';
import { projectStlBufferToSvg } from '@flatsolid/stl-to-svg';

const stl = await fs.readFile('bracket.stl');

// 1:1 mm LightBurn laser-cutting silhouette (closed outer + interior holes)
const result = projectStlBufferToSvg(stl, {
  mode: 'silhouette', // 'silhouette' | 'hlr' | 'feature-edges' | 'z-slice'
  axis: '+z',         // '+z' | '-z' | '+x' | '-x' | '+y' | '-y' (or 'top' | 'front' | 'side' ...)
  preset: 'lightburn-red',
});

console.log({
  dimensionsMm: `${result.widthMm.toFixed(2)} x ${result.heightMm.toFixed(2)} mm`,
  closedLoops: `${result.closedPaths} (${result.outerLoops} outer, ${result.holeLoops} holes)`,
  usedRasterFallback: result.usedRasterFallback,
  timeMs: result.conversionTimeMs.toFixed(1),
});

await fs.writeFile('bracket-cut-1to1.svg', result.svgMarkup, 'utf8');
```

### CommonJS (Node.js)

```js
const fs = require('node:fs');
const { projectStlBufferToSvg } = require('@flatsolid/stl-to-svg');

const stl = fs.readFileSync('bracket.stl');
const blueprint = projectStlBufferToSvg(stl, {
  mode: 'hlr',
  axis: 'front',
  preset: 'blueprint',
});

fs.writeFileSync('bracket-blueprint.svg', blueprint.svgMarkup, 'utf8');
console.log(`Projected ${blueprint.featureSegments} HLR polylines in ${blueprint.conversionTimeMs.toFixed(1)} ms`);
```

### Browser Web Worker (Non-Blocking UI)

`@flatsolid/stl-to-svg` ships a self-contained worker bundle at `@flatsolid/stl-to-svg/worker` (`dist/worker.mjs`) and a typed Promise client that parses once and caches the mesh across axis, mode, and Z-slice updates:

```ts
import { StlProjectionWorkerClient } from '@flatsolid/stl-to-svg';

const client = new StlProjectionWorkerClient();

// 1. Parse once inside the Worker
const summary = await client.loadStl(fileArrayBuffer);
console.log(`${summary.triangleCount} triangles (${summary.sizeXMm} x ${summary.sizeYMm} x ${summary.sizeZMm} mm)`);

// 2. Switch axes or modes instantly without re-parsing
const topCut = await client.project({ mode: 'silhouette', axis: '+z', preset: 'lightburn-red' });
const frontHlr = await client.project({ mode: 'hlr', axis: '-y', preset: 'blueprint' });

// Clean up when unmounting
client.dispose();
```

If your bundler requires an explicit worker URL:

```ts
const worker = new Worker(new URL('@flatsolid/stl-to-svg/worker', import.meta.url), {
  type: 'module',
});
const client = new StlProjectionWorkerClient(worker);
```

---

## Projection Modes & Orthographic Axes

| Mode | Output | Typical Use |
| :--- | :--- | :--- |
| `'silhouette'` | Exact closed CCW outer + CW interior hole loops (`fill-rule="evenodd"`) | LightBurn, Glowforge, laser cutting, CNC templates, Cricut |
| `'hlr'` | Silhouette + front-visible dihedral/rim lines occluded via 2D spatial grid | Technical drawings, engineering blueprints, laser cut + score |
| `'feature-edges'` | Silhouette + all sharp crease edges (including hidden/back creases) | Full wireframe inspection, CAD verification |
| `'z-slice'` | Exact horizontal cross-section cut at `slicePercent` or `sliceZMm` | Multi-tier stepped parts, planar cross-section extraction |

| Canonical Axis | Aliases | Camera View Direction | Projected 2D Basis `[u, v]` |
| :--- | :--- | :--- | :--- |
| `'+z'` | `'top'` | `[0, 0, +1]` | `[+x, +y]` |
| `'-z'` | `'bottom'` | `[0, 0, -1]` | `[+x, -y]` |
| `'-y'` | `'front'` | `[0, -1, 0]` | `[+x, +z]` |
| `'+y'` | `'back'` | `[0, +1, 0]` | `[-x, +z]` |
| `'+x'` | `'side'`, `'right'` | `[+1, 0, 0]` | `[+y, +z]` |
| `'-x'` | `'left'` | `[-1, 0, 0]` | `[-y, +z]` |

---

## API Reference

| Export | Description |
| :--- | :--- |
| `projectStlBufferToSvg(input, options?)` | One-shot Binary or ASCII STL buffer (`ArrayBuffer`, `Uint8Array`, `DataView`, Node `Buffer`) to exact 1:1 mm SVG. |
| `projectTriangleSoupToSvg(positions, options?)` | Projects or Z-slices a non-indexed `Float32Array` (`triangleCount * 9` floats in mm) into 1:1 mm SVG. |
| `parseStlToPositions(input, options?)` | Pure-TS Binary & streaming ASCII STL parser returning `{ positions, triangleCount, inputFormat, bounds }`. |
| `extractExactSilhouette(positions, axis?, onlyFrontFacing?, simplifyTol?)` | Extracts exact Clipper2 closed CCW outer + CW hole loops in CAD mm. |
| `extractFeatureEdges(positions, axis?, mode?, creaseAngleDeg?)` | Extracts sharp dihedral/rim polylines in `'hlr'` (depth-occluded) or `'feature-edges'` mode. |
| `extractHighPolyRasterSilhouette(positions, axis?, onlyFrontFacing?, maxGridDim?)` | Offscreen CPU triangle rasterizer + directed Marching Squares contour extractor for >200k-triangle meshes. |
| `extractZSliceLoops(positions, zMm, simplifyTol?)` | Extracts horizontal Z-plane cross-section closed loops and open chains. |
| `suggestBestSlicePercent(positions, zMin?, zMax?)` | Samples candidate heights to suggest the richest Z-slice percentage. |
| `StlProjectionWorkerClient` | Typed Promise Web Worker client supporting `loadStl`, `project`, `projectBuffer`, `cancel`, and `dispose`. |
| `generateProceduralStlSample(id)` | Generates `'sculpted-medallion'`, `'mounting-bracket'`, or `'precision-gear'` Binary STLs in memory. |
| `buildHighPolyTorusStl(major?, minor?, R?, r?)` | Generates a watertight >200k-triangle Binary STL (default 204,800 tris) for high-poly fallback benchmarking. |

---

## License

MIT © 2026 FlatSolid — see [LICENSE](./LICENSE) and [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

---

Part of **FlatSolid** — https://flatsolid.org
