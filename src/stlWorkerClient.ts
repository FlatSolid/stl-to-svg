import type {
  StlBinaryInput,
  StlToSvgOptions,
  StlToSvgResult,
  StlWorkerLoadSummary,
} from './types.js';
import { normalizeStlInput } from './stlParser.js';
import type {
  StlWorkerRequest,
  StlWorkerResponse,
} from './workerHandler.js';

/**
 * Minimal structural interface satisfied by standard browser `Worker` instances as well as
 * custom/mock workers in Node.js tests (keeps `.d.ts` free of mandatory DOM `Worker` globals).
 */
export interface StlWorkerLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  postMessage(message: any, transfer?: any[]): void;
  terminate(): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onmessage: ((ev: any) => any) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onerror: ((ev: any) => any) | null;
}

export type StlWorkerFactory = () => StlWorkerLike;

export interface StlProjectionWorkerClientOptions {
  /** Pre-created Worker instance to reuse. */
  worker?: StlWorkerLike;
  /** Custom module Worker URL (accepts string or WHATWG `URL`, defaults to `@flatsolid/stl-to-svg/worker`). */
  workerUrl?: string | { readonly href: string };
  /** Custom factory invoked whenever a fresh Worker is needed (including after `cancel()`). */
  factory?: StlWorkerFactory;
}

let customWorkerFactory: StlWorkerFactory | null = null;

/**
 * Registers a custom Web Worker factory (e.g. inline Blob URL Worker for single-file same-origin builds).
 */
export function setStlWorkerFactory(factory: StlWorkerFactory | null): void {
  customWorkerFactory = factory;
}

function isWorkerLike(val: unknown): val is StlWorkerLike {
  return (
    typeof val === 'object' &&
    val !== null &&
    typeof (val as StlWorkerLike).postMessage === 'function' &&
    typeof (val as StlWorkerLike).terminate === 'function'
  );
}

/**
 * Typed Promise client for `@flatsolid/stl-to-svg/worker`, keeping heavy STL parsing,
 * Clipper2 silhouette projection, HLR depth occlusion, Z-slicing, and >200k-triangle raster
 * silhouette extraction off the UI thread.
 */
export class StlProjectionWorkerClient {
  private worker: StlWorkerLike | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  private externalWorker: StlWorkerLike | null = null;
  private workerUrl: string | { readonly href: string } | null = null;
  private instanceFactory: StlWorkerFactory | null = null;

  constructor(workerOrOptions?: StlWorkerLike | StlProjectionWorkerClientOptions) {
    if (isWorkerLike(workerOrOptions)) {
      this.externalWorker = workerOrOptions;
      this.attachWorker(workerOrOptions);
    } else if (workerOrOptions) {
      if (workerOrOptions.worker) {
        this.externalWorker = workerOrOptions.worker;
        this.attachWorker(workerOrOptions.worker);
      } else {
        this.workerUrl = workerOrOptions.workerUrl ?? null;
        this.instanceFactory = workerOrOptions.factory ?? null;
        this.ensureWorker();
      }
    } else {
      this.ensureWorker();
    }
  }

  private createWorker(): StlWorkerLike {
    if (this.externalWorker) return this.externalWorker;
    if (this.instanceFactory) return this.instanceFactory();

    if (this.workerUrl) {
      if (typeof Worker === 'undefined') {
        throw new Error('Global Web Worker constructor is not available in this environment.');
      }
      const resolvedUrl =
        typeof this.workerUrl === 'string' ? this.workerUrl : this.workerUrl.href;
      return new Worker(resolvedUrl, { type: 'module' }) as unknown as StlWorkerLike;
    }

    const globalFactory = (
      globalThis as unknown as {
        __FLATSOLID_STL_TO_SVG_WORKER_FACTORY__?: StlWorkerFactory;
      }
    ).__FLATSOLID_STL_TO_SVG_WORKER_FACTORY__;
    if (customWorkerFactory) return customWorkerFactory();
    if (globalFactory) return globalFactory();

    if (import.meta.url && typeof Worker !== 'undefined') {
      return new Worker(new URL('./worker.mjs', import.meta.url), {
        type: 'module',
      }) as unknown as StlWorkerLike;
    }

    throw new Error(
      'Cannot auto-resolve module Worker URL in this environment. Pass a Worker instance, { workerUrl }, or call setStlWorkerFactory().'
    );
  }

  private attachWorker(w: StlWorkerLike): void {
    this.worker = w;
    w.onmessage = (ev: { data: StlWorkerResponse }) => {
      const msg = ev.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.type === 'error') {
        entry.reject(new Error(msg.message));
      } else if (msg.type === 'loaded') {
        entry.resolve(msg.summary);
      } else if (msg.type === 'projected') {
        entry.resolve(msg.result);
      }
    };
    w.onerror = (ev: { message?: string }) => {
      const err = new Error(ev?.message || 'STL projection worker error.');
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
  }

  private ensureWorker(): StlWorkerLike {
    if (!this.worker) {
      this.attachWorker(this.createWorker());
    }
    return this.worker!;
  }

  /**
   * Parses and caches an STL buffer inside the worker so subsequent `project()` calls
   * across different axes, modes, or slice heights avoid re-parsing.
   */
  public loadStl(input: StlBinaryInput): Promise<StlWorkerLoadSummary> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    const copy = normalizeStlInput(input).slice(0);
    const req: StlWorkerRequest = { id, type: 'load-stl', buffer: copy };
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      worker.postMessage(req, [copy]);
    });
  }

  /**
   * Projects or slices the previously loaded STL inside the worker.
   */
  public project(options: StlToSvgOptions = {}): Promise<StlToSvgResult> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    const req: StlWorkerRequest = { id, type: 'project', options };
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      worker.postMessage(req);
    });
  }

  /** Alias for `project(options)`. */
  public convert(options: StlToSvgOptions = {}): Promise<StlToSvgResult> {
    return this.project(options);
  }

  /**
   * One-shot parse + project inside the worker (also caches the parsed mesh for subsequent `project()` calls).
   */
  public projectBuffer(
    input: StlBinaryInput,
    options: StlToSvgOptions = {}
  ): Promise<StlToSvgResult> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    const copy = normalizeStlInput(input).slice(0);
    const req: StlWorkerRequest = { id, type: 'project-buffer', buffer: copy, options };
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      worker.postMessage(req, [copy]);
    });
  }

  /**
   * Immediately terminates the active worker thread and rejects in-flight jobs with an `AbortError`.
   * The client can still be reused after `cancel()` if created with a factory or `workerUrl`.
   */
  public cancel(reason = 'STL projection cancelled by user.'): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.externalWorker = null;
    }
    const err = new Error(reason);
    err.name = 'AbortError';
    for (const p of this.pending.values()) {
      p.reject(err);
    }
    this.pending.clear();
  }

  public dispose(): void {
    this.cancel('STL projection worker terminated.');
  }
}
