// @vitest-environment node
/** One heavy job at a time: a clip and a local picture never run together, and a waiting one can be stopped. */
import { describe, expect, it } from 'vitest';
import { withHeavyLock } from '../heavy';

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

describe('the heavy lock', () => {
  it('runs the next job only after the one before has finished', async () => {
    const order: string[] = [];
    const first = gate();
    const a = withHeavyLock(async () => {
      order.push('a start');
      await first.promise;
      order.push('a end');
      return 'a';
    });
    const b = withHeavyLock(async () => {
      order.push('b start');
      return 'b';
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(['a start']);
    first.open();
    expect(await a).toBe('a');
    expect(await b).toBe('b');
    expect(order).toEqual(['a start', 'a end', 'b start']);
  });

  it('a job stopped while it waits never runs, and the jobs behind it still do', async () => {
    const first = gate();
    const controller = new AbortController();
    const ran: string[] = [];
    const a = withHeavyLock(async () => {
      ran.push('a');
      await first.promise;
    });
    const waiting = withHeavyLock(async () => {
      ran.push('waiting');
    }, controller.signal);
    const behind = withHeavyLock(async () => {
      ran.push('behind');
      return 'behind';
    });
    controller.abort();
    expect(await waiting).toBeUndefined();
    first.open();
    await a;
    expect(await behind).toBe('behind');
    expect(ran).toEqual(['a', 'behind']);
  });

  it('gives back the lock when the job fails, so the next one still runs', async () => {
    await expect(withHeavyLock(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await withHeavyLock(async () => 'next')).toBe('next');
  });

  it('a job already inside the lock takes it again, such as a picture made for a still, without waiting for itself', async () => {
    const result = await withHeavyLock(async () => withHeavyLock(async () => 'inner'));
    expect(result).toBe('inner');
  });

  it('says once that it is waiting, when another heavy job holds the lock', async () => {
    const first = gate();
    const says: string[] = [];
    const a = withHeavyLock(() => first.promise);
    const b = withHeavyLock(async () => 'b', undefined, () => says.push('waiting'));
    expect(says).toEqual(['waiting']);
    first.open();
    await a;
    expect(await b).toBe('b');
    expect(says).toEqual(['waiting']);
  });
});

it('work left running by a finished job is outside the lock again', async () => {
  let leftBehind: Promise<unknown> | undefined;
  let finish!: () => void;
  const order: string[] = [];
  await withHeavyLock(async () => {
    leftBehind = new Promise((resolve) => setTimeout(resolve, 20)).then(() => withHeavyLock(async () => order.push('left behind')));
  });
  const next = withHeavyLock(() => new Promise<void>((resolve) => (finish = resolve)).then(() => void order.push('next')));
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(order).toEqual([]);
  finish();
  await Promise.all([next, leftBehind]);
  expect(order).toEqual(['next', 'left behind']);
});
