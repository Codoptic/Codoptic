import { describe, expect, it } from 'vitest';
import { WriterSlots } from '../writerSchedule';

// A stopped helper that is queued behind another writer leaves the queue at once and its work never starts.
describe('WriterSlots with a signal', () => {
  it('a waiter whose signal aborts leaves the queue and its work never starts', async () => {
    const slots = new WriterSlots();
    let releaseA!: () => void;
    const a = slots.run(['src/app.ts'], () => new Promise<void>((resolve) => { releaseA = resolve; }));
    const stop = new AbortController();
    let bStarted = false;
    const b = slots.run(['src/app.ts'], async () => { bStarted = true; }, stop.signal);
    stop.abort();
    await expect(b).rejects.toThrow();
    releaseA();
    await a;
    expect(bStarted).toBe(false);
  });

  it('a waiter whose signal is already aborted never starts, even once the slot is free', async () => {
    const slots = new WriterSlots();
    const stop = new AbortController();
    stop.abort();
    let started = false;
    await expect(slots.run(['src/app.ts'], async () => { started = true; }, stop.signal)).rejects.toThrow();
    expect(started).toBe(false);
  });

  it('a waiter with no abort still runs after the other writer', async () => {
    const slots = new WriterSlots();
    const order: string[] = [];
    const a = slots.run(['src/app.ts'], async () => { order.push('a'); });
    const b = slots.run(['src/app.ts'], async () => { order.push('b'); }, new AbortController().signal);
    await Promise.all([a, b]);
    expect(order).toEqual(['a', 'b']);
  });
});
