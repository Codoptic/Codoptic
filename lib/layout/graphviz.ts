/**
 * Graphviz layout via a Web Worker, with the direct (in-thread) layout as the server-side path.
 * The layout itself lives in graphvizCore.ts so the worker can import it without importing this file.
 */
import type { Diagram } from '../ir/types';
import type { LayoutOptions, LayoutResult } from './elk';
import {
  deserializeLayoutResult,
  layoutWithGraphvizDirect,
  serializeLayoutResult,
  type SerializedLayoutResult,
} from './graphvizCore';

export { deserializeLayoutResult, layoutWithGraphvizDirect, serializeLayoutResult };

interface GraphvizWorkerRequest {
  requestId: number;
  diagram: Diagram;
  opts: LayoutOptions;
  kind: 'layout' | 'prewarm';
}

interface GraphvizWorkerResponse {
  requestId: number;
  result?: SerializedLayoutResult;
  error?: string;
}

let graphvizWorker: Worker | null = null;
let graphvizRequestId = 1;

/** Requests waiting on the current worker, so a reset can fail them instead of stranding them. */
const pendingGraphvizRequests = new Map<number, (error: Error) => void>();

function getGraphvizWorker(): Worker {
  if (!graphvizWorker) {
    graphvizWorker = new Worker(new URL('../workers/graphviz-worker.ts', import.meta.url), {
      type: 'module',
    });
  }
  return graphvizWorker;
}

/**
 * Terminate `worker` (when it is still the current one) and fail every request it owned. A stale
 * timeout from an earlier worker must never kill the fresh worker another request is using.
 */
function resetGraphvizWorker(worker: Worker | null = graphvizWorker, reason = 'Graphviz worker was restarted.'): void {
  if (!worker || worker !== graphvizWorker) return;
  worker.terminate();
  graphvizWorker = null;
  const pending = [...pendingGraphvizRequests.values()];
  pendingGraphvizRequests.clear();
  for (const fail of pending) fail(new Error(reason));
}

export function terminateGraphvizWorker(): void {
  resetGraphvizWorker();
}

async function runGraphvizInWorker(
  request: Omit<GraphvizWorkerRequest, 'requestId'>,
  timeoutMs: number,
): Promise<SerializedLayoutResult | undefined> {
  const worker = getGraphvizWorker();
  const requestId = graphvizRequestId++;

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeoutId);
      pendingGraphvizRequests.delete(requestId);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
    };
    const fail = (error: Error) => {
      cleanup();
      reject(error);
    };

    const timeoutId = setTimeout(() => {
      fail(new Error(`Graphviz Wasm timed out after ${Math.round(timeoutMs / 1000)}s.`));
      resetGraphvizWorker(worker, 'Graphviz worker restarted after another layout timed out.');
    }, timeoutMs);

    const onMessage = (event: MessageEvent<GraphvizWorkerResponse>) => {
      if (event.data.requestId !== requestId) return;
      cleanup();
      if (event.data.error) {
        reject(new Error(event.data.error));
        return;
      }
      resolve(event.data.result);
    };

    const onError = (event: ErrorEvent) => {
      fail(new Error(event.message || 'Graphviz Wasm worker crashed.'));
      resetGraphvizWorker(worker, event.message || 'Graphviz Wasm worker crashed.');
    };

    pendingGraphvizRequests.set(requestId, fail);
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.postMessage({ requestId, ...request } satisfies GraphvizWorkerRequest);
  });
}

export async function layoutWithGraphviz(
  diagram: Diagram,
  opts: LayoutOptions,
  timeoutMs = 10_000,
): Promise<LayoutResult> {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return layoutWithGraphvizDirect(diagram, opts);
  }

  const result = await runGraphvizInWorker({ kind: 'layout', diagram, opts }, timeoutMs);
  if (!result) throw new Error('Graphviz Wasm worker did not return a layout.');
  return deserializeLayoutResult(result);
}

export function prewarmGraphvizWasm(): void {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') return;
  const schedule =
    'requestIdleCallback' in window
      ? (cb: () => void) => window.requestIdleCallback(cb, { timeout: 2_000 })
      : (cb: () => void) => window.setTimeout(cb, 250);

  schedule(() => {
    runGraphvizInWorker(
      {
        kind: 'prewarm',
        diagram: {
          meta: { kind: 'flow', source: '' },
          nodes: [],
          groups: [],
          edges: [],
          roots: [],
          diagnostics: [],
        },
        opts: {},
      },
      5_000,
    ).catch((err) => console.debug('[Graphviz] Wasm prewarm skipped:', err));
  });
}

