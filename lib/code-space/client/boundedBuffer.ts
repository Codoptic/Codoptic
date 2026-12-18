/** Terminal output kept in React state; older text is dropped so a chatty command cannot grow it forever. */
export const MAX_TERMINAL_STREAM_CHARS = 200_000;

export const TERMINAL_TRUNCATION_NOTICE = '[earlier output truncated]\n';

/** Appends `chunk` and keeps only the newest `max` characters, marking the cut once. */
export function appendCapped(existing: string, chunk: string, max = MAX_TERMINAL_STREAM_CHARS): string {
  const combined = existing + chunk;
  if (combined.length <= max) return combined;
  const body = combined.startsWith(TERMINAL_TRUNCATION_NOTICE) ? combined.slice(TERMINAL_TRUNCATION_NOTICE.length) : combined;
  const keep = Math.max(0, max - TERMINAL_TRUNCATION_NOTICE.length);
  return TERMINAL_TRUNCATION_NOTICE + body.slice(body.length - keep);
}
