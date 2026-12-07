import {
  createStlProjectionWorkerHandler,
  type StlWorkerRequest,
  type StlWorkerResponse,
} from './workerHandler.js';

export type { StlWorkerRequest, StlWorkerResponse };

interface DedicatedWorkerScopeLike {
  postMessage(message: StlWorkerResponse, transfer?: ArrayBuffer[]): void;
  onmessage: ((ev: { data: StlWorkerRequest }) => void) | null;
}

const isWorkerScope =
  typeof self !== 'undefined' &&
  typeof (self as unknown as Partial<DedicatedWorkerScopeLike>).postMessage === 'function' &&
  typeof (globalThis as unknown as { document?: unknown }).document === 'undefined';

if (isWorkerScope) {
  const ctx = self as unknown as DedicatedWorkerScopeLike;
  const handleRequest = createStlProjectionWorkerHandler();

  ctx.onmessage = (ev: { data: StlWorkerRequest }) => {
    const resp = handleRequest(ev.data);
    ctx.postMessage(resp);
  };
}
