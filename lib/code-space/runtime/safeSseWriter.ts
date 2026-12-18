/**
 * Writes to a ReadableStream controller and becomes a no-op once the client has gone. Without it, the
 * first event after a disconnect throws "Controller is already closed" inside the agent runtime, which
 * then records a run the user (or a client timeout) cancelled as a failure.
 */
export interface SafeSseWriter {
  write(chunk: string): void;
  close(): void;
  readonly closed: boolean;
}

/**
 * A comment line sent while a run is quiet (a long model call, a helper agent). Clients and proxies
 * drop an idle connection: Node's fetch ends a body that is silent for 300 s with "terminated".
 */
export const SSE_KEEPALIVE_MS = 15_000;
export const SSE_KEEPALIVE_FRAME = ': ping\n\n';

export function createSafeSseWriter(controller: ReadableStreamDefaultController<Uint8Array>, signal?: AbortSignal): SafeSseWriter {
  const encoder = new TextEncoder();
  let closed = false;
  signal?.addEventListener('abort', () => {
    closed = true;
  }, { once: true });
  return {
    get closed() {
      return closed;
    },
    write(chunk) {
      if (closed) return;
      try {
        controller.enqueue(encoder.encode(chunk));
      } catch {
        closed = true;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        controller.close();
      } catch {
        // already closed by the runtime or the client
      }
    },
  };
}
