import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { activeRunCount, releaseRunSlot, tryReserveRunSlot, waitForRunSlot } from '../runCapacity';
import { APPROVAL_TIMEOUT_MS, parkToolCall, resetPendingApprovals, resolveApproval, waitForApproval } from '../pendingToolApproval';

// A run waiting for a person's answer costs nothing, so it gives up its run slot and takes one again when answered.
// The wait itself has no fixed limit: a person who steps away finds the question still there (Claude Code's prompt
// does not time out either).

const limitBefore = process.env.CODE_SPACE_MAX_ACTIVE_RUNS;

beforeEach(() => {
  process.env.CODE_SPACE_MAX_ACTIVE_RUNS = '2';
  for (const id of ['a', 'b', 'c', 'd']) releaseRunSlot(id);
  resetPendingApprovals();
});

afterEach(() => {
  for (const id of ['a', 'b', 'c', 'd']) releaseRunSlot(id);
  if (limitBefore === undefined) delete process.env.CODE_SPACE_MAX_ACTIVE_RUNS;
  else process.env.CODE_SPACE_MAX_ACTIVE_RUNS = limitBefore;
  resetPendingApprovals();
});

describe('waiting for a run slot', () => {
  it('takes a free slot at once', async () => {
    await expect(waitForRunSlot('a')).resolves.toBe('acquired');
    expect(activeRunCount()).toBe(1);
  });

  it('waits when every slot is taken and takes the next one that frees, in order', async () => {
    tryReserveRunSlot('a');
    tryReserveRunSlot('b');
    const order: string[] = [];
    const c = waitForRunSlot('c').then((r) => { order.push('c'); return r; });
    const d = waitForRunSlot('d').then((r) => { order.push('d'); return r; });
    await Promise.resolve();
    expect(activeRunCount()).toBe(2);
    releaseRunSlot('a');
    await expect(c).resolves.toBe('acquired');
    expect(activeRunCount()).toBe(2);
    expect(order).toEqual(['c']);
    releaseRunSlot('b');
    await expect(d).resolves.toBe('acquired');
    expect(order).toEqual(['c', 'd']);
  });

  it('stops waiting when the run is stopped, without taking a slot', async () => {
    tryReserveRunSlot('a');
    tryReserveRunSlot('b');
    const controller = new AbortController();
    const waiting = waitForRunSlot('c', controller.signal);
    controller.abort();
    await expect(waiting).resolves.toBe('aborted');
    releaseRunSlot('a');
    expect(activeRunCount()).toBe(1);
  });
});

describe('an approval has no fixed time limit', () => {
  it('the default wait is unbounded: no timer ends it', async () => {
    expect(APPROVAL_TIMEOUT_MS).toBe(0);
    parkToolCall({ toolCallId: 't1', runId: 'a', name: 'run_command', input: {}, createdAt: Date.now() - 24 * 60 * 60_000 });
    let outcome: string | undefined;
    const waiting = waitForApproval('t1').then((o) => { outcome = o; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(outcome).toBeUndefined();
    resolveApproval('t1', 'approved');
    await waiting;
    expect(outcome).toBe('approved');
  });

  it('an explicit timeout still works, for a caller that wants one', async () => {
    parkToolCall({ toolCallId: 't2', runId: 'a', name: 'run_command', input: {}, createdAt: Date.now() });
    await expect(waitForApproval('t2', undefined, 20)).resolves.toBe('timeout');
  });
});

describe('a run parked on an approval, through the executor', () => {
  it('gives up its slot while it waits, takes one again once answered, and queues behind a full house', async () => {
    const { ToolExecutor } = await import('../toolExecutor');
    const events: string[] = [];
    const ctx = { root: process.cwd(), runId: 'a', autonomy: 'approval_required', emit: () => undefined, emitRuntime: async (type: string) => { events.push(type); } } as never;
    expect(tryReserveRunSlot('a').ok).toBe(true);
    const parked = new ToolExecutor().parkApproval({ id: 'tc-park', name: 'run_command', input: { command: 'make' } }, ctx, 'run_command', 'needs approval');
    await new Promise((resolve) => setTimeout(resolve, 10));
    // While it waits, a slot is free for others.
    expect(activeRunCount()).toBe(0);
    expect(tryReserveRunSlot('b').ok).toBe(true);
    expect(tryReserveRunSlot('c').ok).toBe(true);
    // Answered while both slots are taken: it waits for the next free one.
    resolveApproval('tc-park', 'approved');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toContain('run.waiting_for_slot');
    let done = false;
    void parked.then(() => { done = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(done).toBe(false);
    releaseRunSlot('b');
    await expect(parked).resolves.toBeNull();
    expect(activeRunCount()).toBe(2);
  });

  it('a subagent id that holds no slot neither gives one up nor takes one', async () => {
    const { ToolExecutor } = await import('../toolExecutor');
    const ctx = { root: process.cwd(), runId: 'sub-1', autonomy: 'approval_required', emit: () => undefined, emitRuntime: async () => undefined } as never;
    expect(tryReserveRunSlot('a').ok).toBe(true);
    const parked = new ToolExecutor().parkApproval({ id: 'tc-sub', name: 'run_command', input: {} }, ctx, 'run_command', 'x');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(activeRunCount()).toBe(1);
    resolveApproval('tc-sub', 'approved');
    await expect(parked).resolves.toBeNull();
    expect(activeRunCount()).toBe(1);
    releaseRunSlot('sub-1');
  });
});
