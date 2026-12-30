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

  it('a failed or interrupted run offers a retry, a skipped one offers none', () => {
    expect(lineFor(entry('failed')).action).toBe('retry');
    expect(lineFor(entry('interrupted')).action).toBe('retry');
    expect(lineFor(entry('skipped')).action).toBe('none');
  });

  it('puts the lines that need the person first', () => {
    const lines = orderLines([lineFor(entry('pr_open', { issue: 9 })), lineFor(entry('ready', { issue: 3 }))]);
    expect(lines.map((line) => line.issue)).toEqual([3, 9]);
  });
});
