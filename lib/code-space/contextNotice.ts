/**
 * The quiet line a run's feed shows when its conversation is shortened. The Mac and the phone both read it, so they agree on
 * what is said and how often. Old tool output is cleared often in a long run: at most one such line each ten minutes.
 */
export const TRIM_LINE_GAP_MS = 10 * 60_000;

/** The event types that carry the line. */
export const CONTEXT_NOTICE_TYPES = ['context.trimmed', 'context.compacted'] as const;

/** The line for an event, or null when it has none to show. */
export function contextNoticeLine(type: string, payload: Record<string, unknown> | undefined): string | null {
  if (!(CONTEXT_NOTICE_TYPES as readonly string[]).includes(type)) return null;
  const message = typeof payload?.message === 'string' ? payload.message.trim() : '';
  return message ? message.slice(0, 240) : null;
}

/** Whether a shortened-tool-output line may be shown now, given when the last one was shown. */
export function trimLineDue(lastShownAt: number | undefined, at: number): boolean {
  return lastShownAt === undefined || at - lastShownAt >= TRIM_LINE_GAP_MS;
}
