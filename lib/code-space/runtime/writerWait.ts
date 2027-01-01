/**
 * How long a create_files call waits for the writers it started before it returns with the ones still working. A writer
 * that is still going is not stopped: its report reaches the main agent later, once (audit F1).
 */
export const WRITER_WAIT_MS = 5 * 60_000;

export type WriterWaitEnd = 'done' | 'limit' | 'steer';

/**
 * Resolves 'done' when every writer has ended, 'limit' when the time passes first, and 'steer' when the person sends a note
 * to the run first. Nothing is cancelled here: the writers that are still working go on.
 */
export function waitForWriters(all: Promise<unknown>, options: { limitMs: number; steer?: Promise<unknown> }): Promise<WriterWaitEnd> {
  return new Promise<WriterWaitEnd>((resolve) => {
    const timer = setTimeout(() => resolve('limit'), options.limitMs);
    void all.then(() => {
      clearTimeout(timer);
      resolve('done');
    });
    void options.steer?.then(() => {
      clearTimeout(timer);
      resolve('steer');
    });
  });
}
