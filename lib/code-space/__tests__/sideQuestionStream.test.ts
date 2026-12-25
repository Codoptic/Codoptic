import { describe, expect, it } from 'vitest';
import { encodeSideEvent, parseSideFrames } from '@/lib/code-space/sideQuestionStream';

describe('side answer frames', () => {
  it('round-trips each event through encode and parse', () => {
    const frames = [
      encodeSideEvent({ type: 'source', source: 'live', omittedMessages: 0 }),
      encodeSideEvent({ type: 'delta', delta: 'Hello\nworld' }),
      encodeSideEvent({ type: 'done' }),
    ].join('');
    const { events, rest } = parseSideFrames(frames);
    expect(rest).toBe('');
    expect(events).toEqual([
      { type: 'source', source: 'live', omittedMessages: 0 },
      { type: 'delta', delta: 'Hello\nworld' },
      { type: 'done' },
    ]);
  });

  it('keeps an incomplete frame for the next read', () => {
    const whole = encodeSideEvent({ type: 'delta', delta: 'abc' });
    const first = parseSideFrames(whole.slice(0, 10));
    expect(first.events).toEqual([]);
    const second = parseSideFrames(first.rest + whole.slice(10));
    expect(second.events).toEqual([{ type: 'delta', delta: 'abc' }]);
  });

  it('skips a malformed frame and an unknown event, and keeps the rest', () => {
    const buffer = ['data: {not json}\n\n', 'data: {"type":"surprise"}\n\n', encodeSideEvent({ type: 'done' })].join('');
    expect(parseSideFrames(buffer).events).toEqual([{ type: 'done' }]);
  });

  it('ignores keep-alive comments', () => {
    expect(parseSideFrames(': ping\n\n').events).toEqual([]);
  });
});
