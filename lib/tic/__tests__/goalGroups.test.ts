import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkFacts } from '../goalFacts';
import { eachRuleOf, groupProblem } from '../goalGroups';

const GOAL = 'trial/books holds 6 ledgers, ledger-1.txt to ledger-6.txt, two for each month in order. Each ledger has a line “Month: <month>”.';
let folder = '';

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-groups-'));
  await mkdir(path.join(folder, 'trial', 'books'), { recursive: true });
});
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

const write = (months: string[]) => Promise.all(months.map((month, i) => writeFile(path.join(folder, 'trial', 'books', `ledger-${i + 1}.txt`), `Month: ${month}\nTotal: 5.00\n`)));

describe('so many for each', () => {
  it('names the count that is wrong and the file to change, and the goal is not met', async () => {
    await write(['January', 'January', 'February', 'March', 'March', 'March']);
    const said = await groupProblem(GOAL, folder, 'trial/books');
    expect(said).toContain('“two for each month”');
    expect(said).toContain('1 for February, 3 for March');
    const facts = await checkFacts(GOAL, folder);
    expect(facts.ok).toBe(false);
    expect(facts.problems.join(' ')).toContain('1 for February');
  });

  it('says which file is out of place when the runs are otherwise clear', async () => {
    const goal = 'trial/books holds 6 ledgers, three for each month.';
    await write(['January', 'January', 'January', 'January', 'February', 'February']);
    expect(await groupProblem(goal, folder, 'trial/books')).toContain('ledger-4.txt says January among the February ones');
  });

  it('is quiet when the groups are right', async () => {
    await write(['January', 'January', 'February', 'February', 'March', 'March']);
    expect(await groupProblem(GOAL, folder, 'trial/books')).toBeNull();
    expect((await checkFacts(GOAL, folder)).problems.filter((p) => p.includes('for each'))).toEqual([]);
  });

  it('asks nothing the goal did not say, or that the files do not state', async () => {
    await write(['January', 'January', 'January', 'February', 'March', 'March']);
    expect(eachRuleOf('Write 6 ledgers in trial/books, one row for the grand total')).toBeNull();
    expect(eachRuleOf('trial/books holds 6 ledgers, and report.md has a table with one row for each month')).toBeNull();
    expect(eachRuleOf('trial/books holds 6 ledgers, one row for each month in report.md and two ledgers per month')).toMatchObject({ each: 2, label: 'month' });
    expect(await groupProblem('trial/books holds 6 ledgers in order', folder, 'trial/books')).toBeNull();
    expect(await groupProblem('trial/books holds 6 ledgers, two for each customer', folder, 'trial/books')).toBeNull();
    expect(await groupProblem('Two for each month', folder, 'elsewhere')).toBeNull();
  });
});
