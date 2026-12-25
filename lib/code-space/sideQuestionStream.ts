/**
 * The frames a side answer streams in. Client-safe (no server imports): the route encodes them, the page parses them.
 */
export type SideStreamEvent =
  | { type: 'source'; source: 'live' | 'saved'; omittedMessages: number }
  | { type: 'delta'; delta: string }
  | { type: 'done' }
  | { type: 'error'; message: string };

export function encodeSideEvent(event: SideStreamEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

const KNOWN_TYPES = new Set(['source', 'delta', 'done', 'error']);

/**
 * Splits complete frames off a buffer. A frame that is not yet complete stays in `rest`; a frame that is not a known event is
 * dropped, so a stray line from a proxy cannot break the answer.
 */
export function parseSideFrames(buffer: string): { events: SideStreamEvent[]; rest: string } {
  const events: SideStreamEvent[] = [];
  const parts = buffer.split('\n\n');
  const rest = parts.pop() ?? '';
  for (const frame of parts) {
    const data = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data) continue;
    try {
      const parsed = JSON.parse(data) as { type?: unknown };
      if (typeof parsed.type === 'string' && KNOWN_TYPES.has(parsed.type)) events.push(parsed as SideStreamEvent);
    } catch {
      // A malformed frame is skipped: the rest of the answer still arrives.
    }
  }
  return { events, rest };
}
