import { describe, expect, it } from 'vitest';
import { recent } from '../context';
import type { Entry } from '../types';

const entry = (id: number, role: string, text: string, extra: Record<string, unknown> = {}) => ({ id: `e${id}`, at: id, role, text, ...extra }) as unknown as Entry;

/** A person's question, then forty tool steps: each a call (in a Tic line) and its result, with no new message. */
function longChain(steps: number, resultChars: number): Entry[] {
  const entries: Entry[] = [entry(0, 'you', 'Find the bug')];
  let at = 1;
  for (let step = 0; step < steps; step += 1) {
    entries.push(entry(at++, 'tic', '', { toolCalls: [{ id: `c${step}`, name: 'read_file', input: {} }] }));
    entries.push(entry(at++, 'tool', 'x'.repeat(resultChars), { toolCallId: `c${step}`, toolName: 'read_file' }));
  }
  return entries;
}

const chars = (entries: readonly Entry[]) => entries.reduce((sum, item) => sum + item.text.length + (item.toolCalls ? JSON.stringify(item.toolCalls).length : 0), 0);

describe('Tic context window during a long chain of tool calls', () => {
  it('keeps the window within the budget when no new message is in it', () => {
    const entries = longChain(40, 5_000);
    const window = recent(entries, 60_000);
    expect(chars(window)).toBeLessThanOrEqual(60_000);
    expect(window.length).toBeGreaterThan(0);
  });

  it('starts the window where every kept result still has its call', () => {
    const window = recent(longChain(40, 5_000), 60_000);
    const calls = new Set(window.flatMap((item) => (item.toolCalls ?? []).map((call) => call.id)));
    for (const item of window) {
      if (item.role === 'tool') expect(calls.has(item.toolCallId!)).toBe(true);
    }
    expect(window[0]!.role).not.toBe('tool');
  });

  it('still starts at the person’s message when it fits', () => {
    const window = recent([entry(0, 'you', 'Hello'), entry(1, 'tic', 'Hi there')], 60_000);
    expect(window[0]!.role).toBe('you');
  });

  it('still sends the last entry alone when that entry is larger than the budget', () => {
    const window = recent(longChain(1, 90_000), 60_000);
    expect(window.map((item) => item.role)).toEqual(['tic', 'tool']);
  });
});
