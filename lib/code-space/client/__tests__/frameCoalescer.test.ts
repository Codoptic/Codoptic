import { describe, expect, it } from 'vitest';
import { createDeltaCoalescer, type FrameScheduler } from '../frameCoalescer';

function manualScheduler() {
  const queue: Array<() => void> = [];
  const scheduler: FrameScheduler = {
    schedule(cb) {
      queue.push(cb);
      return () => {
        const index = queue.indexOf(cb);
        if (index >= 0) queue.splice(index, 1);
      };
    },
  };
  return { scheduler, frame: () => queue.splice(0).forEach((cb) => cb()), size: () => queue.length };
}

describe('createDeltaCoalescer', () => {
  it('merges many deltas into one flush per frame', () => {
    const { scheduler, frame, size } = manualScheduler();
    const flushed: string[] = [];
    const c = createDeltaCoalescer((t) => flushed.push(t), scheduler);
    for (const token of ['Hel', 'lo', ' ', 'world']) c.push(token);
    expect(size()).toBe(1);
    expect(flushed).toEqual([]);
    frame();
    expect(flushed).toEqual(['Hello world']);
    c.push('!');
    frame();
    expect(flushed).toEqual(['Hello world', '!']);
  });

  it('flush() emits pending text immediately and cancels the scheduled frame', () => {
    const { scheduler, frame, size } = manualScheduler();
    const flushed: string[] = [];
    const c = createDeltaCoalescer((t) => flushed.push(t), scheduler);
    c.push('a');
    c.flush();
    expect(flushed).toEqual(['a']);
    expect(size()).toBe(0);
    frame();
    expect(flushed).toEqual(['a']);
    c.flush();
    expect(flushed).toEqual(['a']);
  });

  it('dispose drops pending text', () => {
    const { scheduler, frame } = manualScheduler();
    const flushed: string[] = [];
    const c = createDeltaCoalescer((t) => flushed.push(t), scheduler);
    c.push('a');
    expect(c.pending).toBe(true);
    c.dispose();
    frame();
    expect(flushed).toEqual([]);
    expect(c.pending).toBe(false);
  });

  it('ignores empty deltas', () => {
    const { scheduler, size } = manualScheduler();
    const c = createDeltaCoalescer(() => undefined, scheduler);
    c.push('');
    expect(size()).toBe(0);
  });
});
