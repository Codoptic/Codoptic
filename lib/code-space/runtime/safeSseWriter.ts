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
