import { describe, expect, it } from 'vitest';
import { drainQueue } from './syncQueue';

describe('drainQueue', () => {
  it('sends every change in order and empties the queue', async () => {
    const queue = ['a', 'b'];
    const sent: string[] = [];
    const result = await drainQueue(queue, async (item) => { sent.push(item); return 'ok'; });
    expect(sent).toEqual(['a', 'b']);
    expect(queue).toEqual([]);
    expect(result).toBe('idle');
  });

  it('stops at a refused change and keeps it and the rest for the person to see', async () => {
    const queue = ['a', 'b', 'c'];
    const result = await drainQueue(queue, async (item) => (item === 'b' ? 'stale' : 'ok'));
    expect(result).toBe('stale');
    expect(queue).toEqual(['b', 'c']);
  });

  it('keeps everything when the network is down, and says offline', async () => {
    const queue = ['a'];
    const result = await drainQueue(queue, async () => 'offline');
    expect(result).toBe('offline');
    expect(queue).toEqual(['a']);
  });
});
