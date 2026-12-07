import {
  buildHighPolyTorusStl,
  generateProceduralStlSample,
  parseStlToPositions,
  projectStlBufferToSvg,
} from '../dist/index.mjs';

const medallion = generateProceduralStlSample('sculpted-medallion');
const bracket = generateProceduralStlSample('mounting-bracket');
const gear = generateProceduralStlSample('precision-gear');
const highPolyTorus = buildHighPolyTorusStl(320, 320, 28, 12);

// Warm up V8 JIT
projectStlBufferToSvg(bracket, { mode: 'silhouette', axis: '+z' });
projectStlBufferToSvg(bracket, { mode: 'hlr', axis: '+z' });

const cases = [
  {
    name: 'Mounting Bracket',
    buffer: bracket,
    mode: 'silhouette',
    axis: '+z',
  },
  {
    name: 'Mounting Bracket',
    buffer: bracket,
    mode: 'hlr',
    axis: '+z',
  },
  {
    name: 'Mounting Bracket',
    buffer: bracket,
    mode: 'feature-edges',
    axis: '-y',
  },
  {
    name: 'Precision Gear',
    buffer: gear,
    mode: 'silhouette',
    axis: '+z',
  },
  {
    name: 'Precision Gear',
    buffer: gear,
    mode: 'hlr',
    axis: '+z',
  },
  {
    name: 'Precision Gear',
    buffer: gear,
    mode: 'feature-edges',
    axis: '+z',
  },
  {
    name: 'Sculpted Medallion',
    buffer: medallion,
    mode: 'silhouette',
    axis: '+z',
  },
  {
    name: 'Sculpted Medallion',
    buffer: medallion,
    mode: 'hlr',
    axis: '+z',
  },
  {
    name: 'Sculpted Medallion',
    buffer: medallion,
    mode: 'feature-edges',
    axis: '+z',
  },
  {
    name: 'High-Poly Torus (>200k)',
    buffer: highPolyTorus,
    mode: 'silhouette',
    axis: '+z',
  },
];

const rows = [];
for (const c of cases) {
  const parsed = parseStlToPositions(c.buffer);
  const res = projectStlBufferToSvg(c.buffer, {
    mode: c.mode,
    axis: c.axis,
  });
  rows.push({
    model: c.name,
    tris: parsed.triangleCount.toLocaleString(),
    mode: `${c.mode} (${c.axis})`,
    engine: res.usedRasterFallback ? 'Raster MS' : 'Exact Clipper2',
    loops: `${res.closedPaths} (${res.outerLoops} outer, ${res.holeLoops} ${res.holeLoops === 1 ? 'hole' : 'holes'})`,
    features: res.featureSegments.toLocaleString(),
    dims: `${res.widthMm.toFixed(2)} x ${res.heightMm.toFixed(2)} mm`,
    svgKb: `${(res.svgSizeBytes / 1024).toFixed(1)} KB (${res.svgSizeBytes.toLocaleString()} B)`,
    timeMs: `${res.conversionTimeMs.toFixed(1)} ms`,
  });
}

console.log(
  '| Model | Triangles | Mode (Axis) | Engine | Closed Loops | Feature Lines | Exact 1:1 Dimensions | SVG Size | Time |'
);
console.log('| :--- | ---: | :--- | :--- | :--- | ---: | :--- | ---: | ---: |');
for (const r of rows) {
  console.log(
    `| **${r.model}** | ${r.tris} | \`${r.mode}\` | ${r.engine} | ${r.loops} | ${r.features} | ${r.dims} | ${r.svgKb} | ${r.timeMs} |`
  );
}
