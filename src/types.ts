export type Vec2 = [number, number];

export type StlBinaryInput = ArrayBuffer | ArrayBufferView;

export type StlFileFormat = 'binary' | 'ascii';

export type CanonicalProjectionAxis = '+z' | '-z' | '+x' | '-x' | '+y' | '-y';

export type ProjectionAxisAlias =
  | 'top'
  | 'bottom'
  | 'front'
  | 'back'
  | 'side'
  | 'right'
  | 'left';

export type ProjectionAxis = CanonicalProjectionAxis | ProjectionAxisAlias;

export type ProjectionMode = 'silhouette' | 'hlr' | 'feature-edges' | 'z-slice';

export type FeatureEdgeMode = 'hlr' | 'feature-edges' | 'wireframe';

export type LaserPreset = 'lightburn-red' | 'black' | 'cricut-fill' | 'blueprint';

export type StlSampleId =
  | 'sculpted-medallion'
  | 'mounting-bracket'
  | 'precision-gear';

export interface StlBoundingBox {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  sizeXMm: number;
  sizeYMm: number;
  sizeZMm: number;
}

export interface ParseStlOptions {
  /**
   * Center mesh around X=0, Y=0 and ground Z minimum to Z=0 (default `true`).
   * Preserves exact millimeter dimensions while normalizing arbitrary CAD origins.
   */
  centerAndGround?: boolean;
}

export interface ParsedStlMesh {
  /** Non-indexed triangle soup (`triangleCount * 9` float32 coordinates in mm). */
  positions: Float32Array;
  /** Number of valid non-degenerate triangles parsed. */
  triangleCount: number;
  /** Total triangle count declared/read before filtering degenerate faces. */
  rawTriangleCount: number;
  /** Number of zero-area or non-finite degenerate triangles removed. */
  degenerateRemoved: number;
  /** Detected source file format (`'binary'` or `'ascii'`). */
  inputFormat: StlFileFormat;
  /** Input byte size. */
  inputBytes: number;
  /** Bounding box of `positions` (after optional centering/grounding). */
  bounds: StlBoundingBox;
  /** Bounding box of the original STL coordinates prior to centering/grounding. */
  originalBounds: StlBoundingBox;
  sizeXMm: number;
  sizeYMm: number;
  sizeZMm: number;
}

export interface StlToSvgOptions {
  /**
   * Projection or slicing mode:
   * - `'silhouette'` (default): exact 1:1 mm closed outer+holes contours for laser cutting / CNC / Cricut.
   * - `'hlr'`: Hidden Line Removal engineering blueprint (front-visible crease & silhouette edges with depth occlusion).
   * - `'feature-edges'`: all sharp dihedral crease edges (including hidden/back edges).
   * - `'z-slice'`: horizontal cross-section cut at a given Z height.
   */
  mode?: ProjectionMode;
  /**
   * Orthographic projection axis (default `'+z'` / `'top'`).
   * Supports canonical signed axes (`'+z'`, `'-z'`, `'+x'`, `'-x'`, `'+y'`, `'-y'`)
   * and friendly CAD aliases (`'top'`, `'bottom'`, `'front'`, `'back'`, `'side'`, `'right'`, `'left'`).
   */
  axis?: ProjectionAxis;
  /** Z-slice height as a percentage of mesh height in `[0..100]` (default `50`, used in `'z-slice'` mode). */
  slicePercent?: number;
  /** Explicit Z-slice plane coordinate in mm (overrides `slicePercent` when provided). */
  sliceZMm?: number;
  /** Dihedral crease threshold in degrees for `'hlr'` and `'feature-edges'` (default `32`). */
  creaseAngleDeg?: number;
  /** Ramer-Douglas-Peucker simplification tolerance in mm (default `0.03`). */
  simplifyToleranceMm?: number;
  /** Smooth curved closed-loop segments into cubic Bezier curves while keeping sharp corners crisp (default `false`). */
  smoothCurves?: boolean;
  /** Output SVG stroke/fill styling preset (default `'lightburn-red'`). */
  preset?: LaserPreset;
  /** Base stroke width in mm (default `0.15`). */
  strokeWidthMm?: number;
  /** Padding margin around projected geometry in the SVG viewBox in mm (default `2.0`). */
  paddingMm?: number;
  /**
   * Project only triangles facing the orthographic camera (`normal · viewDir > 0`, default `true`).
   * Set to `false` for non-watertight shells or meshes with inconsistent face winding.
   */
  onlyFrontFacing?: boolean;
  /**
   * Include closed silhouette contours alongside feature lines in `'hlr'` and `'feature-edges'` modes (default `true`).
   */
  includeSilhouette?: boolean;
  /**
   * Triangle count threshold above which projection automatically switches to fast CPU raster
   * silhouette + Marching Squares extraction (default `200000`).
   */
  highPolyThreshold?: number;
  /** Max grid dimension in pixels for high-poly raster silhouette fallback (default `1024`, clamped `[256, 2048]`). */
  rasterResolution?: number;
  /** Center XY and ground Z=0 when parsing raw STL buffers (default `true`). */
  centerAndGround?: boolean;
}

export interface StlToSvgResult {
  /** Self-contained 1:1 millimeter SVG document markup. */
  svgMarkup: string;
  /** UTF-8 byte length of `svgMarkup`. */
  svgSizeBytes: number;
  /** Effective projection/slice mode used. */
  mode: ProjectionMode;
  /** Effective canonical orthographic projection axis. */
  axis: CanonicalProjectionAxis;
  /** Exact 1:1 projected geometry width in mm (excluding SVG viewBox padding). */
  widthMm: number;
  /** Exact 1:1 projected geometry height in mm (excluding SVG viewBox padding). */
  heightMm: number;
  /** Total SVG canvas width in mm (`widthMm + paddingMm * 2`). */
  svgWidthMm: number;
  /** Total SVG canvas height in mm (`heightMm + paddingMm * 2`). */
  svgHeightMm: number;
  /** Z-plane coordinate in mm when `mode === 'z-slice'`, otherwise `0`. */
  sliceZMm: number;
  /** Total number of closed loops emitted (outer contours + interior holes). */
  closedPaths: number;
  /** Number of CCW outer contour loops. */
  outerLoops: number;
  /** Number of CW interior hole loops. */
  holeLoops: number;
  /** Number of open (non-closed) segment chains (can occur on non-watertight Z-slices). */
  brokenSegments: number;
  /** Number of chained HLR / feature-edge polylines emitted. */
  featureSegments: number;
  /** Total vertex count across all emitted closed loops, open paths, and feature polylines. */
  totalVertices: number;
  /** Number of source mesh triangles processed. */
  triangleCount: number;
  /** Whether automatic high-poly CPU raster silhouette fallback was used. */
  usedRasterFallback: boolean;
  /** Total wall-clock processing time in milliseconds. */
  conversionTimeMs: number;
  /** Non-fatal diagnostic warnings. */
  warnings: string[];
  /** Extracted 2D closed contour loops in CAD mm (CCW outers, CW holes). */
  closedLoops: Vec2[][];
  /** Extracted 2D open polyline chains in CAD mm. */
  openPaths: Vec2[][];
  /** Extracted 2D HLR or crease feature polylines in CAD mm. */
  featurePaths: Vec2[][];
  /** Source STL format when invoked via `projectStlBufferToSvg`. */
  inputFormat?: StlFileFormat;
  /** Source 3D mesh extents in mm. */
  sourceSizeMm: {
    x: number;
    y: number;
    z: number;
  };
}

export interface StlWorkerLoadSummary {
  triangleCount: number;
  inputFormat: StlFileFormat;
  sizeXMm: number;
  sizeYMm: number;
  sizeZMm: number;
  zMin: number;
  zMax: number;
  suggestedSlicePercent: number;
}

export interface StlSampleMetadata {
  id: StlSampleId;
  name: string;
  description: string;
  approxDimensionsMm: [number, number, number];
}
