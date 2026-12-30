// @vitest-environment node
/**
 * A goal's finish line is checked against the files, by code. A claim the files disagree with is never met: the ledger's
 * grand total, a missing file, a wrong count, a wrong date and a wrong last line each stop the goal from being met.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkFacts, sharedShape } from '../goalFacts';

const LEDGER_GOAL = 'Keep working until trial/ledger.md lists every invoice in trial/invoices with its total, and its grand total equals the sum of those twelve totals.';
// The twelve invoice totals the live trial's ledger was built from; they add up to 8,357.96, and the ledger claimed 8,407.86.
const AMOUNTS = [123.45, 234.56, 345.67, 456.78, 567.89, 678.90, 789.01, 890.12, 901.23, 1012.34, 1123.45, 1234.56];
const SUM = 8357.96; // the sum of AMOUNTS, to the cent

let folder = '';
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-facts-'));
  await mkdir(path.join(folder, 'trial', 'invoices'), { recursive: true });
  for (let i = 0; i < AMOUNTS.length; i += 1) {
    await writeFile(path.join(folder, 'trial', 'invoices', `invoice-${String(i + 1).padStart(2, '0')}.txt`), `Invoice ${i + 1}\nTotal: $${AMOUNTS[i]!.toFixed(2)}\n`);
  }
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

async function ledger(grand: string): Promise<void> {
  const rows = AMOUNTS.map((a, i) => `| invoice-${String(i + 1).padStart(2, '0')}.txt | $${a.toFixed(2)} |`).join('\n');
  await writeFile(path.join(folder, 'trial', 'ledger.md'), `| Invoice | Total |\n|---|---|\n${rows}\n\nGrand total: ${grand}\n`);
}

describe('the ledger goal is checked by the files', () => {
  it('a grand total that does not match the invoices is never met: the files add up to 8,357.96, not 8,407.86', async () => {
    await ledger('$8,407.86');
    const facts = await checkFacts(LEDGER_GOAL, folder);
    expect(facts.ok).toBe(false);
    expect(facts.problems.join(' ')).toContain('8,407.86');
    expect(facts.problems.join(' ')).toContain(SUM.toFixed(2));
  });

  it('a grand total that matches the invoices holds, and the check quotes the line it read', async () => {
    await ledger('$8,357.96');
    const facts = await checkFacts(LEDGER_GOAL, folder);
    expect(facts.problems).toEqual([]);
    expect(facts.ok).toBe(true);
    expect(facts.quotes.join('\n')).toContain('Grand total: $8,357.96');
  });
});

describe('a monthly table is checked against the ledgers it sums', () => {
  const MONTH_GOAL = 'Keep working until trial/report.md has a table of the months with the total of each month\'s ledgers in trial/ledgers, and its grand total equals the sum of all the ledger totals.';
  async function monthly(report: string): Promise<void> {
    await mkdir(path.join(folder, 'trial', 'ledgers'), { recursive: true });
    await writeFile(path.join(folder, 'trial', 'ledgers', 'ledger-01.txt'), 'Month: January\nItem: Rent 100.00\nTotal: $100.00\n');
    await writeFile(path.join(folder, 'trial', 'ledgers', 'ledger-02.txt'), 'Month: January\nItem: Food 200.25\nTotal: $200.25\n');
    await writeFile(path.join(folder, 'trial', 'ledgers', 'ledger-03.txt'), 'Month: February\nItem: Fuel 50.00\nTotal: $50.00\n');
    await writeFile(path.join(folder, 'trial', 'report.md'), report);
  }

  it('a month row that does not match its ledgers is never met, even when the grand total is right', async () => {
    await monthly('| Month | Total |\n|---|---|\n| January 2026 | 300.25 |\n| February 2026 | 60.00 |\n| **Grand Total** | **360.25** |\n');
    const facts = await checkFacts(MONTH_GOAL, folder);
    expect(facts.ok).toBe(false);
    expect(facts.problems.join(' ')).toContain('February');
    expect(facts.problems.join(' ')).toContain('60.00');
  });

  it('a monthly table that matches its ledgers holds', async () => {
    await monthly('| Month | Total |\n|---|---|\n| January 2026 | 300.25 |\n| February 2026 | 50.00 |\n| **Grand Total** | **350.25** |\n');
    const facts = await checkFacts(MONTH_GOAL, folder);
    expect(facts.problems).toEqual([]);
    expect(facts.ok).toBe(true);
  });
});

describe('a bare file name is found where it lives', () => {
  it('ledger-01.txt named by the goal, kept in trial/ledgers, is found and is not reported missing', async () => {
    await mkdir(path.join(folder, 'trial', 'ledgers'), { recursive: true });
    await writeFile(path.join(folder, 'trial', 'ledgers', 'ledger-01.txt'), 'Month: January\nTotal: $240.00\n');
    const facts = await checkFacts('Keep working until ledger-01.txt has a Total line with dollars.', folder);
    expect(facts.problems).toEqual([]);
    expect(facts.quotes.join('\n')).toContain('ledger-01.txt');
  });

  it('a bare file name that is nowhere in the Tic folder is still reported missing', async () => {
    const facts = await checkFacts('Keep working until ledger-99.txt has a Total line with dollars.', folder);
    expect(facts.ok).toBe(false);
    expect(facts.problems.join(' ')).toContain('ledger-99.txt is not in your Tic folder');
  });
});

describe('other finish lines are checked the same way', () => {
  it('a file the goal names that is missing is never met', async () => {
    const facts = await checkFacts('Keep working until trial/report.md has the figures.', folder);
    expect(facts.ok).toBe(false);
    expect(facts.problems.join(' ')).toContain('trial/report.md is not in your Tic folder');
  });

  it('a count that is wrong is never met: 39 numbered lines when 40 are asked for', async () => {
    const lines = Array.from({ length: 39 }, (_, i) => `${i + 1}. Idea ${i + 1}`).join('\n');
    await writeFile(path.join(folder, 'ideas.md'), `${lines}\nTotal: 40\n`);
    const facts = await checkFacts('Keep working until ideas.md has 40 different numbered ideas, and its last line says “Total: 40”.', folder);
    expect(facts.ok).toBe(false);
    expect(facts.problems.join(' ')).toContain('39 numbered lines, but the goal asks for 40');
  });

  it('a date that is not in the file is never met', async () => {
    await writeFile(path.join(folder, 'log.md'), '2026-11-04 Paid the electricity\n');
    const facts = await checkFacts('Keep working until log.md lists the payment dated 2026-11-03.', folder);
    expect(facts.ok).toBe(false);
    expect(facts.problems.join(' ')).toContain('2026-11-03 is not in log.md');
  });

  it('a last line that is not the one asked for is never met', async () => {
    await writeFile(path.join(folder, 'short.md'), '1. Mint\n2. Chives\nTotal: 4\n');
    const facts = await checkFacts('Keep working until short.md has 2 numbered herbs, and its last line says “Total: 2”.', folder);
    expect(facts.ok).toBe(false);
    expect(facts.problems.join(' ')).toContain('Total: 4');
  });
});

describe('a counted file the goal names is an example, not the report', () => {
  const GOAL = 'trial/ledgers holds 3 ledgers, ledger-001.txt to ledger-003.txt. Each ledger has a line “Month: <month>” and a last line “Total: <amount>”. And trial/report.md has a table with one row for each month and its total, and a last row “Grand total”, all matching the ledgers.';
  async function finished(january: string): Promise<void> {
    await mkdir(path.join(folder, 'trial', 'ledgers'), { recursive: true });
    await writeFile(path.join(folder, 'trial', 'ledgers', 'ledger-001.txt'), 'Month: January\nItem: 100.00\nTotal: 100.00\n');
    await writeFile(path.join(folder, 'trial', 'ledgers', 'ledger-002.txt'), 'Month: January\nItem: 200.25\nTotal: 200.25\n');
    await writeFile(path.join(folder, 'trial', 'ledgers', 'ledger-003.txt'), 'Month: February\nItem: 50.00\nTotal: 50.00\n');
    await writeFile(path.join(folder, 'trial', 'report.md'), `| Month | Total |\n|---|---|\n| January | ${january} |\n| February | 50.00 |\n| Grand total | 350.25 |\n`);
  }

  it('finished work holds: no monthly row is asked of a ledger', async () => {
    await finished('300.25');
    expect((await checkFacts(GOAL, folder)).problems).toEqual([]);
  });

  it('a wrong month in the real report is still caught', async () => {
    await finished('301.25');
    expect((await checkFacts(GOAL, folder)).problems.join(' ')).toContain('trial/report.md gives 301.25 for January');
  });

  it('whole amounts are compared too, and an extra column is not taken for the total', async () => {
    const write = (january: string, grand: string) => writeFile(path.join(folder, 'trial', 'report.md'), `| Month | Total | Ledgers |\n|---|---|---|\n| January | ${january} | 2 |\n| February | 666 | 1 |\n| **Grand total** | **${grand}** | 3 |\n`);
    await mkdir(path.join(folder, 'trial', 'ledgers'), { recursive: true });
    await writeFile(path.join(folder, 'trial', 'ledgers', 'ledger-001.txt'), 'Month: January\nItem: 123\nItem: 456\nItem: 789\nTotal: 1368');
    await writeFile(path.join(folder, 'trial', 'ledgers', 'ledger-002.txt'), 'Month: January\nItem: 777\nItem: 888\nItem: 999\nTotal: 2664');
    await writeFile(path.join(folder, 'trial', 'ledgers', 'ledger-003.txt'), 'Month: February\nItem: 111\nItem: 222\nItem: 333\nTotal: 666');
    await write('4,032', '4698');
    expect((await checkFacts(GOAL, folder)).problems).toEqual([]);
    await write('4,132', '4798');
    const wrong = (await checkFacts(GOAL, folder)).problems.join(' ');
    expect(wrong).toContain('for January');
    expect(wrong).toContain('add up to 4698.00');
  });

  it('tells what the files have in common, so one opened ledger is not the only proof', async () => {
    await finished('300.25');
    for (const [name, month, a, b, total] of [['001', 'January', 60, 40, 100], ['002', 'January', 200, 0.25, 200.25], ['003', 'February', 20, 30, 50]] as const) {
      await writeFile(path.join(folder, 'trial', 'ledgers', `ledger-${name}.txt`), `Month: ${month}\nItem: ${a}\nItem: ${b}\nTotal: ${total}\n`);
    }
    const { quotes, problems } = await checkFacts(GOAL, folder);
    expect(problems).toEqual([]);
    expect(quotes).toContain('3 of 3 files in trial/ledgers have exactly these lines, in this order: “Month: <words>”, “Item: <amount>”, “Item: <amount>”, “Total: <amount>” (ledger-001.txt, ledger-002.txt, ledger-003.txt)');
    expect(quotes).toContain('“Month:” in file order: January in 2, then February in 1');
    expect(quotes).toContain('In 3 of 3 of them the last amount is the sum of the amounts before it');
  });

  it('says nothing of files that are each written their own way', async () => {
    for (const [name, words] of [['a', 'One line'], ['b', 'Another\nof two'], ['c', 'Some: words\nand more\nand more']] as const) await writeFile(path.join(folder, 'trial', `${name}.md`), words);
    expect(await sharedShape(folder, 'trial')).toEqual([]);
  });

  it('a last line asked of one of two named files holds when one of them has it', async () => {
    await writeFile(path.join(folder, 'trial', 'plan.md'), 'A plan\n');
    await writeFile(path.join(folder, 'trial', 'list.md'), 'One\nTotal: 40\n');
    const goal = 'trial/plan.md has a plan and trial/list.md is a list whose last line says “Total: 40”';
    expect((await checkFacts(goal, folder)).problems).toEqual([]);
    await writeFile(path.join(folder, 'trial', 'list.md'), 'One\nTotal: 39\n');
    expect((await checkFacts(goal, folder)).ok).toBe(false);
  });
});
