/**
 * The design chat's transcript: a pure reducer over the events the turn route streams, and a parser for the lines it sends.
 * The component only draws what this returns, so the behaviour can be tested without a page.
 */

export type ChatEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; name: string; ok: boolean; summary: string }
  | { type: 'reply'; text: string }
  | { type: 'done'; reason: 'answered' | 'steps' | 'stopped' | 'error'; text: string; message?: string; code?: 'no_model' }
  | { type: 'error'; message: string };

export type Line =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; name: string; ok: boolean; summary: string }
  /** `action` is a link the person can follow from the notice, such as to Settings. */
  | { kind: 'notice'; tone: 'info' | 'error'; text: string; action?: { label: string; href: string } };

/** Keeps whole lines: a chunk may end half way through one, which waits for the next chunk. */
export function parseLines(pending: string, chunk: string): { events: ChatEvent[]; rest: string } {
  const parts = (pending + chunk).split('\n');
  const rest = parts.pop() ?? '';
  const events: ChatEvent[] = [];
  for (const line of parts) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as ChatEvent;
      if (event && typeof event === 'object' && 'type' in event) events.push(event);
    } catch {
      // A line that is not JSON is dropped rather than shown; the turn carries on.
    }
  }
  return { events, rest };
}

/** Words said by the person, and the turn's answer. Text from the model joins the last assistant line. */
export function addUserLine(lines: Line[], text: string): Line[] {
  return [...lines, { kind: 'user', text }];
}

export function applyEvent(lines: Line[], event: ChatEvent): Line[] {
  switch (event.type) {
    case 'text': {
      const last = lines[lines.length - 1];
      if (last?.kind === 'assistant') return [...lines.slice(0, -1), { kind: 'assistant', text: last.text + event.delta }];
      return [...lines, { kind: 'assistant', text: event.delta }];
    }
    case 'tool':
      return [...lines, { kind: 'tool', name: event.name, ok: event.ok, summary: event.summary }];
    case 'reply': {
      // The whole reply stands after the changes it speaks of, in place of the words streamed while the turn ran.
      const from = lines.map((line) => line.kind).lastIndexOf('user') + 1;
      return [...lines.slice(0, from), ...lines.slice(from).filter((line) => line.kind !== 'assistant'), { kind: 'assistant', text: event.text }];
    }
    case 'error':
      return [...lines, { kind: 'notice', tone: 'error', text: event.message }];
    case 'done':
      return doneNotice(lines, event);
  }
}

function doneNotice(lines: Line[], event: Extract<ChatEvent, { type: 'done' }>): Line[] {
  if (event.code === 'no_model') return [...lines, { kind: 'notice', tone: 'error', text: event.message ?? 'A model is needed. Add one in Settings.', action: { label: 'Open Settings', href: '/settings#models' } }];
  if (event.message) return [...lines, { kind: 'notice', tone: 'error', text: event.message }];
  if (event.reason === 'stopped') return [...lines, { kind: 'notice', tone: 'info', text: 'Stopped. Nothing from this turn was saved unless a change is shown above.' }];
  if (event.reason === 'steps') return [...lines, { kind: 'notice', tone: 'info', text: 'The agent reached its step limit. Ask it to carry on from here.' }];
  return lines;
}

/** Whether a failed tool line should be shown as a problem the person can see. */
export function isProblem(line: Line): boolean {
  return (line.kind === 'tool' && !line.ok) || (line.kind === 'notice' && line.tone === 'error');
}
