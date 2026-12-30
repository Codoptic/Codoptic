import { describe, expect, it } from 'vitest';
import { lineFor, orderLines } from '../view';
import type { LedgerEntry } from '../ledger';

const entry = (state: LedgerEntry['state'], over: Partial<LedgerEntry> = {}): LedgerEntry => ({ key: `issue#${over.issue ?? 5}:2`, issue: 5, title: 'Add search', url: 'u', state, reason: '', startedAt: 1, updatedAt: 1, ...over });

describe('the one-place page', () => {
  it('a ready run waits for a yes and needs the person', () => {
    const line = lineFor(entry('ready'));
    expect(line).toMatchObject({ current: 'Pull request', action: 'open_review', needsYou: true, waitingFor: 'Your yes, to open the pull request' });
    expect(line.done).toEqual(['Issue', 'Working']);
  });

  it('a merged change shows Merged done and Healthy as the stage it is at', () => {
    expect(lineFor(entry('merged'))).toMatchObject({ current: 'Healthy', done: ['Issue', 'Working', 'Pull request', 'Merged'] });
  });

  it('a broken main needs the person, and says nothing was merged', () => {
    const line = lineFor(entry('broken'));
    expect(line.needsYou).toBe(true);
    expect(line.waitingFor).toContain('nothing is merged');
  });

  it('a merged change being watched, and a break waiting for a fix, are not finished; healthy ones are', () => {
    expect(lineFor(entry('merged'))).toMatchObject({ finished: false, phase: 'Watching main' });
    expect(lineFor(entry('healthy'))).toMatchObject({ finished: true, phase: 'Healthy' });
    const brk = entry('broken', { kind: 'break', culpritOurs: false, brokenCheck: 'test', brokenFirstBad: 'b2c3', brokenLastGood: 'a1b2' });
    expect(lineFor(brk)).toMatchObject({ finished: false, phase: 'Main is failing', action: 'start_fix' });
    expect(lineFor({ ...brk, fixKey: 'repair#test@b2c3' })).toMatchObject({ finished: false, phase: 'Main is failing', action: 'none' });
    expect(lineFor(entry('closed'))).toMatchObject({ finished: true });
  });

  it('a failed repair of main offers Try the fix again; a closed break says main is healthy again', () => {
    const failedRepair = entry('failed', { kind: 'repair', reason: 'The copy could not be made' });
    expect(lineFor(failedRepair)).toMatchObject({ action: 'retry_fix', needsYou: true });
    const closed = entry('closed', { kind: 'break', reason: '"test" passes again on M3, so this break is closed.' });
    const line = lineFor(closed);
    expect(line.current).toBe('Healthy');
    expect(line.done).toEqual(['Issue', 'Working', 'Pull request', 'Merged']);
    expect(line.waitingFor).toContain('passes again on M3');
    expect(line.action).toBe('none');
  });

  it('a failed or interrupted run offers a retry, a skipped one offers none', () => {
    expect(lineFor(entry('failed')).action).toBe('retry');
    expect(lineFor(entry('interrupted')).action).toBe('retry');
    expect(lineFor(entry('skipped')).action).toBe('none');
  });

  it('puts the lines that need the person first', () => {
    const lines = orderLines([lineFor(entry('pr_open', { issue: 9 })), lineFor(entry('ready', { issue: 3 }))]);
    expect(lines.map((line) => line.issue)).toEqual([3, 9]);
  });

  it('a break from someone else’s commit offers Start a fix; a repair in progress offers nothing', () => {
    const brk = lineFor(entry('broken', { kind: 'break', culpritOurs: false, brokenFirstBad: 'M2', brokenCheck: 'test' }));
    expect(brk).toMatchObject({ action: 'start_fix', needsYou: true });
    expect(lineFor(entry('working', { kind: 'repair', culpritOurs: true })).action).toBe('none');
  });
});
