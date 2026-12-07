import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type * as PackageApi from '../src/index.js';
import {
  createStlProjectionWorkerHandler,
  generateProceduralStlSample,
  projectStlBufferToSvg,
  StlProjectionWorkerClient,
  type StlWorkerLike,
  type StlWorkerRequest,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** In-process mock Web Worker backed by the real worker message handler. */
function createInProcessWorker(): {
  worker: StlWorkerLike;
  isTerminated: () => boolean;
} {
  const handle = createStlProjectionWorkerHandler();
  let terminated = false;
  const worker: StlWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(msg: StlWorkerRequest) {
      if (terminated) return;
      queueMicrotask(() => {
        if (terminated) return;
        const resp = handle(msg);
        worker.onmessage?.({ data: resp });
      });
    },
    terminate() {
      terminated = true;
    },
  };
  return { worker, isTerminated: () => terminated };
}

describe('StlProjectionWorkerClient & Worker Handler', () => {
  it('loads an STL once and projects across multiple modes & axes inside the worker', async () => {
    const mock = createInProcessWorker();
    const client = new StlProjectionWorkerClient(mock.worker);
    const bracket = generateProceduralStlSample('mounting-bracket');

    const summary = await client.loadStl(bracket);
    expect(summary.inputFormat).toBe('binary');
    expect(summary.triangleCount).toBeGreaterThan(1000);
    expect(summary.sizeXMm).toBeCloseTo(92, 1);
    expect(summary.sizeYMm).toBeCloseTo(64, 1);
    expect(summary.sizeZMm).toBeCloseTo(18, 1);

    const sil = await client.project({ mode: 'silhouette', axis: '+z' });
    const hlr = await client.convert({ mode: 'hlr', axis: '-y' });
    const directSil = projectStlBufferToSvg(bracket, { mode: 'silhouette', axis: '+z' });

    expect(sil.svgMarkup).toBe(directSil.svgMarkup);
    expect(sil.closedPaths).toBe(8);
    expect(hlr.mode).toBe('hlr');
    expect(hlr.axis).toBe('-y');
    expect(hlr.featureSegments).toBeGreaterThan(0);

    client.dispose();
    expect(mock.isTerminated()).toBe(true);
  });

  it('supports one-shot projectBuffer and propagates errors & cancel() cleanly', async () => {
    let spawned = 0;
    const client = new StlProjectionWorkerClient({
      factory: () => {
        spawned++;
        return createInProcessWorker().worker;
      },
    });

    // Project before loading should reject cleanly
    await expect(client.project({ mode: 'silhouette' })).rejects.toThrow(/No STL loaded/i);

    // One-shot projectBuffer with a pooled Node Buffer
    const gear = generateProceduralStlSample('precision-gear');
    const pooled = Buffer.alloc(gear.byteLength + 64);
    pooled.set(new Uint8Array(gear), 32);
    const view = pooled.subarray(32, 32 + gear.byteLength);

    const res = await client.projectBuffer(view, { mode: 'feature-edges', axis: '+z' });
    expect(res.closedPaths).toBe(8);
    expect(res.featureSegments).toBeGreaterThan(0);

    // Preemptive cancel rejects pending promise with AbortError and lets factory respawn cleanly
    const pendingPromise = client.project({ mode: 'hlr', axis: '+x' });
    client.cancel('Aborted by test');
    await expect(pendingPromise).rejects.toThrow(/Aborted by test/);

    const afterCancel = await client.projectBuffer(gear, { mode: 'silhouette', axis: '+z' });
    expect(afterCancel.closedPaths).toBe(8);
    expect(spawned).toBe(2);

    client.dispose();
  });
});

describe('Built ESM (dist/index.mjs) and CJS (dist/index.cjs) Parity', () => {
  it('produces identical SVG output across built ESM and CommonJS bundles', async () => {
    const distEsmUrl = pathToFileURL(path.resolve(__dirname, '../dist/index.mjs')).href;
    const distCjsPath = path.resolve(__dirname, '../dist/index.cjs');
    const esm = (await import(distEsmUrl)) as typeof PackageApi;
    const require = createRequire(import.meta.url);
    const cjs = require(distCjsPath) as typeof PackageApi;

    const sampleBuf = esm.generateProceduralStlSample('mounting-bracket');

    for (const mode of ['silhouette', 'hlr', 'feature-edges', 'z-slice'] as const) {
      const opts =
        mode === 'z-slice'
          ? { mode, slicePercent: 20 }
          : { mode, axis: '+z' as const };

      const rEsm = esm.projectStlBufferToSvg(sampleBuf, opts);
      const rCjs = cjs.projectStlBufferToSvg(sampleBuf, opts);

      expect(rCjs.svgMarkup).toBe(rEsm.svgMarkup);
      expect(rCjs.widthMm).toBeCloseTo(rEsm.widthMm, 6);
      expect(rCjs.heightMm).toBeCloseTo(rEsm.heightMm, 6);
      expect(rCjs.closedPaths).toBe(rEsm.closedPaths);
      expect(rCjs.featureSegments).toBe(rEsm.featureSegments);
    }
  });

  it('executes the self-contained built dist/worker.mjs bundle in a dedicated worker global scope', async () => {
    const distWorkerUrl = pathToFileURL(path.resolve(__dirname, '../dist/worker.mjs')).href;
    const prevSelf = (globalThis as unknown as { self?: unknown }).self;

    const responses: Array<{ id: number; type: string; summary?: unknown; result?: { closedPaths: number; widthMm: number } }> = [];
    const fakeScope: {
      postMessage: (msg: { id: number; type: string; summary?: unknown; result?: { closedPaths: number; widthMm: number } }) => void;
      onmessage: ((ev: { data: StlWorkerRequest }) => void) | null;
    } = {
      postMessage(msg) {
        responses.push(msg);
      },
      onmessage: null,
    };

    (globalThis as unknown as { self: unknown }).self = fakeScope;
    try {
      await import(`${distWorkerUrl}?t=${Date.now()}`);
      expect(typeof fakeScope.onmessage).toBe('function');

      const bracket = generateProceduralStlSample('mounting-bracket');
      fakeScope.onmessage!({ data: { id: 1, type: 'load-stl', buffer: bracket } });
      fakeScope.onmessage!({ data: { id: 2, type: 'project', options: { mode: 'silhouette', axis: '+z' } } });

      expect(responses).toHaveLength(2);
      expect(responses[0].type).toBe('loaded');
      expect(responses[1].type).toBe('projected');
      expect(responses[1].result?.closedPaths).toBe(8);
      expect(responses[1].result?.widthMm).toBeCloseTo(92, 1);
    } finally {
      if (prevSelf === undefined) {
        delete (globalThis as unknown as { self?: unknown }).self;
      } else {
        (globalThis as unknown as { self: unknown }).self = prevSelf;
      }
    }
  });
});
