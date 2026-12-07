export type {
  CanonicalProjectionAxis,
  FeatureEdgeMode,
  LaserPreset,
  ParsedStlMesh,
  ParseStlOptions,
  ProjectionAxis,
  ProjectionAxisAlias,
  ProjectionMode,
  StlBinaryInput,
  StlBoundingBox,
  StlFileFormat,
  StlSampleId,
  StlSampleMetadata,
  StlToSvgOptions,
  StlToSvgResult,
  StlWorkerLoadSummary,
  Vec2,
} from './types.js';

export {
  CANONICAL_AXES,
  getAxisViewDir,
  normalizeProjectionAxis,
  projectPoint2D,
  projectPointWithDepth,
} from './axes.js';

export {
  cleanRing,
  rdpOpen,
  signedArea,
  simplifyClosedLoop,
} from './geometry.js';

export {
  detectStlFormat,
  encodeAsciiStlFromSoup,
  encodeBinaryStlFromSoup,
  normalizeStlInput,
  parseStlToPositions,
} from './stlParser.js';

export { extractFeatureEdges } from './hlr.js';

export {
  chaikinSmoothClosed,
  extractClosedContoursFromMask,
  extractHighPolyRasterSilhouette,
} from './rasterSilhouette.js';

export {
  DEFAULT_HIGH_POLY_THRESHOLD,
  extractExactSilhouette,
  extractZSliceLoops,
  projectStlBufferToSvg,
  projectTriangleSoupToSvg,
  suggestBestSlicePercent,
} from './stlSoupEngine.js';

export {
  createStlProjectionWorkerHandler,
  type StlWorkerRequest,
  type StlWorkerResponse,
} from './workerHandler.js';

export {
  setStlWorkerFactory,
  StlProjectionWorkerClient,
  type StlProjectionWorkerClientOptions,
  type StlWorkerFactory,
  type StlWorkerLike,
} from './stlWorkerClient.js';

export {
  buildHighPolyTorusStl,
  buildMountingBracketStl,
  buildPrecisionGearStl,
  buildSculptedMedallionStl,
  generateProceduralStlSample,
  STL_SAMPLE_CATALOG,
} from './proceduralStlSamples.js';
