// @vitest-environment node
/**
 * How a goal is shown: its name reads from its finish line ("120 ledgers and a report"), its progress line counts what is in the
 * folder ("64 of 120 ledgers written"), and a met goal says in one sentence what was checked.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { goalName, goalOutcomeWords, type GoalState } from '../goal';
import { checkFacts, followCount, progressOf } from '../goalFacts';

const LINE = 'Keep working until trial/ledgers holds one hundred and twenty ledgers, ledger-01.txt to ledger-120.txt, and trial/report.md has a table of the twelve months.';
let folder = '';
beforeEach(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'tic-presentation-')); });
afterEach(async () => { await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

describe('the name', () => {
  it('reads from the finish line: the count, the thing counted, and the report', () => {
    expect(goalName(LINE)).toBe('120 ledgers and a report');
  });
});

describe('the progress line', () => {
  it('counts the files in the folder against the count the finish line asks for', async () => {
    await mkdir(path.join(folder, 'trial/ledgers'), { recursive: true });
    for (let index = 1; index <= 64; index += 1) await writeFile(path.join(folder, `trial/ledgers/ledger-${String(index).padStart(2, '0')}.txt`), 'x');
    expect(await progressOf(LINE, folder)).toEqual({ done: 64, total: 120, noun: 'ledgers' });
  });

  it('counts ledgers the finish line names by example, and more than were asked for is enough', async () => {
    await mkdir(path.join(folder, 'trial/ledgers'), { recursive: true });
    for (let index = 1; index <= 121; index += 1) await writeFile(path.join(folder, `trial/ledgers/ledger-${String(index).padStart(2, '0')}.txt`), 'x');
    expect(await progressOf(LINE, folder)).toMatchObject({ done: 121, total: 120 });
    expect((await checkFacts(LINE, folder)).problems.join(' ')).not.toContain('are in the folder');
  });

  it('does not count the summary beside the invoices as an invoice', async () => {
    await mkdir(path.join(folder, 'out/june'), { recursive: true });
    for (const name of ['invoice-1.md', 'invoice-2.md', 'summary.md']) await writeFile(path.join(folder, 'out/june', name), 'x');
    const line = 'Keep working until out/june holds 3 invoices and out/june/summary.md lists them.';
    expect(await progressOf(line, folder)).toMatchObject({ done: 2, total: 3 });
  });

  it('does not measure rows or ideas by the number of files', async () => {
    await mkdir(path.join(folder, 'out/june'), { recursive: true });
    await writeFile(path.join(folder, 'out/june/plan.md'), 'x');
    expect(await progressOf('Keep working until a table of 30 rows is in out/june now.', folder)).toBeNull();
  });

  it('gives nothing when the finish line names no folder to count', async () => {
    expect(await progressOf('Keep working until the leases are booked.', folder)).toBeNull();
  });
});

describe('a met goal says what was checked', () => {
  it('lists what the facts checked, in one sentence', async () => {
    await mkdir(path.join(folder, 'trial/ledgers'), { recursive: true });
    await writeFile(path.join(folder, 'trial/ledgers/ledger-01.txt'), 'Month: January\nItem: 5.00\nTotal: $5.00\n');
    await writeFile(path.join(folder, 'trial/report.md'), '| Month | Total |\n| January | $5.00 |\n');
    const fact = await checkFacts('Keep working until trial/ledgers/ledger-01.txt is read and trial/report.md has a table of the months.', folder);
    expect(fact.ok).toBe(true);
    expect(fact.checked.length).toBeGreaterThan(0);
  });

  it('a met goal shows the checked sentence rather than the model’s own words', () => {
    const state: GoalState = { condition: LINE, turns: 9, startedAt: 0, ended: 'met', lastSummary: 'I think it is done.', checkedWords: 'Checked 120 ledgers, 12 monthly rows and the grand total. All match.' };
    expect(goalOutcomeWords(state)).toBe('Met. Checked 120 ledgers, 12 monthly rows and the grand total. All match.');
  });

  it('a stopped goal says in one line how many files were written', () => {
    const state: GoalState = { condition: LINE, turns: 40, startedAt: 0, ended: 'stopped', counts: { done: 110, total: 120, noun: 'ledgers' } };
    expect(goalOutcomeWords(state)).toBe('Stopped. 110 files were written.');
  });
});

describe('the count while a turn works', () => {
  it('is told once for each change, and not after the turn has ended', async () => {
    const told: number[] = [];
    let done = 0;
    const stop = followCount(async () => ({ done, total: 5, noun: 'ledgers' }), (now) => { told.push(now.done); }, 0, 5);
    const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    await later(40);
    done = 3;
    await later(60);
    stop();
    done = 5;
    await later(40);
    expect(told).toEqual([3]);
  });
});
