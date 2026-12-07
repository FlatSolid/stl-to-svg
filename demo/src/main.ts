import {
  generateProceduralStlSample,
  StlProjectionWorkerClient,
  type CanonicalProjectionAxis,
  type LaserPreset,
  type ProjectionMode,
  type StlSampleId,
  type StlToSvgResult,
  type StlWorkerLoadSummary,
} from '@flatsolid/stl-to-svg';

const fileInput = document.getElementById('file-input') as HTMLInputElement;
const dropzone = document.getElementById('dropzone') as HTMLLabelElement;
const filePill = document.getElementById('file-pill') as HTMLSpanElement;
const sampleButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.sample-btn'));
const modeInputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="mode"]'));
const axisInputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="axis"]'));
const sliceBox = document.getElementById('slice-box') as HTMLDivElement;
const slicePctInput = document.getElementById('slice-pct') as HTMLInputElement;
const slicePctLabel = document.getElementById('slice-pct-label') as HTMLElement;
const presetSelect = document.getElementById('preset-select') as HTMLSelectElement;
const smoothCurvesInput = document.getElementById('smooth-curves') as HTMLInputElement;
const downloadBtn = document.getElementById('download-btn') as HTMLButtonElement;
const copyBtn = document.getElementById('copy-btn') as HTMLButtonElement;
const errorBox = document.getElementById('error-box') as HTMLParagraphElement;
const themeToggle = document.getElementById('theme-toggle') as HTMLButtonElement;

const engineBadge = document.getElementById('engine-badge') as HTMLSpanElement;
const dimsBadge = document.getElementById('dims-badge') as HTMLSpanElement;
const metricDims = document.getElementById('metric-dims') as HTMLDivElement;
const metricCanvas = document.getElementById('metric-canvas') as HTMLSpanElement;
const metricLoops = document.getElementById('metric-loops') as HTMLDivElement;
const metricLoopDetail = document.getElementById('metric-loop-detail') as HTMLSpanElement;
const metricFeatures = document.getElementById('metric-features') as HTMLDivElement;
const metricVerts = document.getElementById('metric-verts') as HTMLSpanElement;
const metricTime = document.getElementById('metric-time') as HTMLDivElement;
const metricSize = document.getElementById('metric-size') as HTMLSpanElement;
const stageLabel = document.getElementById('stage-label') as HTMLSpanElement;
const sourceMeta = document.getElementById('source-meta') as HTMLSpanElement;
const svgStage = document.getElementById('svg-stage') as HTMLDivElement;
const warningStrip = document.getElementById('warning-strip') as HTMLDivElement;

const client = new StlProjectionWorkerClient();

let currentFileBase = 'mounting-bracket';
let currentSummary: StlWorkerLoadSummary | null = null;
let latestResult: StlToSvgResult | null = null;
let renderSeq = 0;

function getSelectedMode(): ProjectionMode {
  const checked = modeInputs.find((i) => i.checked);
  return (checked?.value as ProjectionMode) ?? 'silhouette';
}

function getSelectedAxis(): CanonicalProjectionAxis {
  const checked = axisInputs.find((i) => i.checked);
  return (checked?.value as CanonicalProjectionAxis) ?? '+z';
}

function showError(msg: string | null) {
  if (!msg) {
    errorBox.hidden = true;
    errorBox.textContent = '';
  } else {
    errorBox.hidden = false;
    errorBox.textContent = msg;
  }
}

function updateResultUi(res: StlToSvgResult) {
  latestResult = res;
  downloadBtn.disabled = false;
  copyBtn.disabled = false;

  engineBadge.textContent = res.usedRasterFallback
    ? 'Raster Silhouette (>200k)'
    : res.mode === 'z-slice'
      ? 'Exact Z-Slicer'
      : res.mode === 'hlr'
        ? 'Clipper2 + HLR Grid'
        : res.mode === 'feature-edges'
          ? 'Clipper2 + Crease Edges'
          : 'Exact Clipper2';
  engineBadge.className = res.usedRasterFallback
    ? 'badge badge-warn'
    : 'badge badge-success';

  const dimStr = `${res.widthMm.toFixed(2)} × ${res.heightMm.toFixed(2)} mm`;
  dimsBadge.textContent = `1:1 ${dimStr}`;
  metricDims.textContent = dimStr;
  metricCanvas.textContent = `SVG viewBox: ${res.svgWidthMm.toFixed(2)} × ${res.svgHeightMm.toFixed(2)} mm`;

  metricLoops.textContent = `${res.closedPaths}`;
  metricLoopDetail.textContent = `${res.outerLoops} outer · ${res.holeLoops} holes${res.brokenSegments > 0 ? ` · ${res.brokenSegments} open` : ''}`;

  metricFeatures.textContent = res.featureSegments.toLocaleString();
  metricVerts.textContent = `${res.totalVertices.toLocaleString()} total vertices`;

  metricTime.textContent = `${res.conversionTimeMs.toFixed(1)} ms`;
  metricSize.textContent = `${(res.svgSizeBytes / 1024).toFixed(1)} KB (${res.svgSizeBytes.toLocaleString()} B)`;

  stageLabel.textContent =
    res.mode === 'z-slice'
      ? `Z-Slice @ Z=${res.sliceZMm.toFixed(2)} mm`
      : `Mode: ${res.mode} · Axis: ${res.axis.toUpperCase()}`;

  // Safe SVG preview via DOMParser (no raw innerHTML injection)
  const doc = new DOMParser().parseFromString(res.svgMarkup, 'image/svg+xml');
  const svgEl = doc.documentElement;
  svgStage.replaceChildren(document.importNode(svgEl, true));

  if (res.warnings.length > 0) {
    warningStrip.hidden = false;
    warningStrip.textContent = res.warnings.join(' ');
  } else {
    warningStrip.hidden = true;
    warningStrip.textContent = '';
  }
}

async function runProjection() {
  if (!currentSummary) return;
  const seq = ++renderSeq;
  showError(null);

  const mode = getSelectedMode();
  const axis = getSelectedAxis();
  const preset = presetSelect.value as LaserPreset;
  const slicePercent = Number(slicePctInput.value);

  sliceBox.hidden = mode !== 'z-slice';
  slicePctLabel.textContent = `${slicePercent}%`;

  try {
    const res = await client.project({
      mode,
      axis,
      preset,
      slicePercent,
      smoothCurves: smoothCurvesInput.checked,
    });
    if (seq !== renderSeq) return;
    updateResultUi(res);
  } catch (err) {
    if (seq !== renderSeq) return;
    showError(err instanceof Error ? err.message : String(err));
  }
}

async function loadStlArrayBuffer(buffer: ArrayBuffer, label: string) {
  showError(null);
  currentFileBase = label.replace(/\.stl$/i, '');
  filePill.textContent = label;
  svgStage.replaceChildren();
  const loading = document.createElement('span');
  loading.className = 'stage-placeholder';
  loading.textContent = 'Parsing & projecting in Web Worker...';
  svgStage.appendChild(loading);

  try {
    const summary = await client.loadStl(buffer);
    currentSummary = summary;
    slicePctInput.value = String(summary.suggestedSlicePercent);
    slicePctLabel.textContent = `${summary.suggestedSlicePercent}%`;
    sourceMeta.textContent = `${summary.triangleCount.toLocaleString()} tris · ${summary.inputFormat.toUpperCase()} · ${summary.sizeXMm.toFixed(1)}×${summary.sizeYMm.toFixed(1)}×${summary.sizeZMm.toFixed(1)} mm`;
    await runProjection();
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
}

async function loadSample(sampleId: StlSampleId) {
  for (const btn of sampleButtons) {
    btn.classList.toggle('active', btn.dataset.sample === sampleId);
  }
  const buf = generateProceduralStlSample(sampleId);
  await loadStlArrayBuffer(buf, `${sampleId}.stl`);
}

for (const btn of sampleButtons) {
  btn.addEventListener('click', () => {
    const id = btn.dataset.sample as StlSampleId;
    void loadSample(id);
  });
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  for (const btn of sampleButtons) btn.classList.remove('active');
  void file.arrayBuffer().then((buf) => loadStlArrayBuffer(buf, file.name));
});

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});

dropzone.addEventListener('dragleave', () => {
  dropzone.classList.remove('dragover');
});

dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  for (const btn of sampleButtons) btn.classList.remove('active');
  void file.arrayBuffer().then((buf) => loadStlArrayBuffer(buf, file.name));
});

for (const input of modeInputs) {
  input.addEventListener('change', () => void runProjection());
}
for (const input of axisInputs) {
  input.addEventListener('change', () => void runProjection());
}
presetSelect.addEventListener('change', () => void runProjection());
smoothCurvesInput.addEventListener('change', () => void runProjection());
slicePctInput.addEventListener('input', () => {
  slicePctLabel.textContent = `${slicePctInput.value}%`;
  void runProjection();
});

downloadBtn.addEventListener('click', () => {
  if (!latestResult) return;
  const blob = new Blob([latestResult.svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${currentFileBase}-${latestResult.mode}-${latestResult.axis}.svg`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

copyBtn.addEventListener('click', async () => {
  if (!latestResult) return;
  try {
    await navigator.clipboard.writeText(latestResult.svgMarkup);
    const prev = copyBtn.textContent;
    copyBtn.textContent = 'Copied!';
    setTimeout(() => {
      copyBtn.textContent = prev;
    }, 1200);
  } catch {
    showError('Clipboard write failed in this browser context.');
  }
});

themeToggle.addEventListener('click', () => {
  const root = document.documentElement;
  const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  root.setAttribute('data-theme', next);
});

void loadSample('mounting-bracket');
