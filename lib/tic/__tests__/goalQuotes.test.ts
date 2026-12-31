// @vitest-environment node
/**
 * Research goals: the first and last files of a range are part of the count, and a quote that must be word for word is compared
 * with the pages that were opened. Nothing is asked of a goal that does not ask for exact quotes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkFacts, progressOf } from '../goalFacts';
import { checkQuotes, checkSamePage } from '../goalQuotes';

const GOAL = 'trial/sources holds 3 notes, source-01.md to source-03.md, each about a different web page. Each note has a line “URL: <address>” and a line “Quote: <one sentence copied word for word from the page>”. And trial/report.md answers the question.';
const page = (text: string) => ({ tool: 'fetch_page', text });

let folder = '';
const note = (n: number, quote: string) => writeFile(path.join(folder, 'trial', 'sources', `source-0${n}.md`), `Title: Page ${n}\nURL: https://pages.example/${n}\nQuote: ${quote}\nPoint: It helps.\n`);
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-quotes-'));
  await mkdir(path.join(folder, 'trial', 'sources'), { recursive: true });
  await writeFile(path.join(folder, 'trial', 'report.md'), 'The answer [1] [2] [3].\n');
  await note(1, '“Trees shade the street — and cool the air.”');
  await note(2, 'Light paving stays cooler … than dark paving in the sun.');
  await note(3, 'Planners may use a mix of many cooling measures.');
});
afterEach(() => rm(folder, { recursive: true, force: true }));

describe('a range of files', () => {
  it('counts its first and last file, which the finish line names', async () => {
    expect(await progressOf(GOAL, folder)).toEqual({ done: 3, total: 3, noun: 'notes' });
    expect((await checkFacts(GOAL, folder)).ok).toBe(true);
  });

  it('still leaves out a file of another kind that the finish line names', async () => {
    await writeFile(path.join(folder, 'trial', 'sources', 'index.md'), 'All of them.\n');
    expect(await progressOf(`${GOAL} And trial/sources/index.md lists them.`, folder)).toMatchObject({ done: 3 });
  });
});

describe('a different page each', () => {
  it('names two notes about the same page, only when the finish line asks for different ones', async () => {
    await writeFile(path.join(folder, 'trial', 'sources', 'source-03.md'), 'URL: http://www.pages.example/1/\nQuote: Something else.\n');
    const dir = path.join(folder, 'trial', 'sources');
    expect((await checkSamePage(GOAL, dir)).problem).toContain('source-01.md and source-03.md are about the same page');
    expect((await checkFacts(GOAL, folder)).ok).toBe(false);
    expect(await checkSamePage('trial/sources holds 3 notes on street trees', dir)).toEqual({ problem: null, told: null });
  });
});

describe('quotes copied word for word', () => {
  const pages = [page('Trees shade the street - and cool the air. Light paving stays cooler, tests show, than dark paving in\nthe sun.')];

  it('names the note whose quote is on no page that was opened, and passes true ones whatever their dashes and gaps', async () => {
    const facts = await checkFacts(GOAL, folder, async () => pages);
    expect(facts.ok).toBe(false);
    expect(facts.problems.join(' ')).toContain('source-03.md (https://pages.example/3)');
    expect(facts.problems.join(' ')).not.toMatch(/source-0[12]/u);
  });

  it('does not take Tic’s own file, or a search of its own words, as the page', async () => {
    const own = [...pages, { tool: 'file_read', text: 'Quote: Planners may use a mix of many cooling measures.' }, { tool: 'search_history', text: 'Planners may use a mix of many cooling measures.' }];
    expect((await checkQuotes(GOAL, path.join(folder, 'trial', 'sources'), own)).problem).toContain('source-03.md');
  });

  it('is met once the page holds the words', async () => {
    expect((await checkFacts(GOAL, folder, async () => [...pages, page('Planners may use a mix of many cooling measures.')])).ok).toBe(true);
  });

  it('tells the final check what it compared, and which addresses were really the page', async () => {
    const at = { tool: 'fetch_page', text: 'Page 1\nhttps://www.pages.example/1\n\nTrees shade the street, and cool the air.' };
    const { quotes } = await checkFacts(GOAL, folder, async () => [at, ...pages]);
    expect(quotes.join(' ')).toContain('2 of 3 are there word for word, and for 1 of them the page is the one at the note');
  });

  it('asks nothing when the finish line does not ask for exact words, or a quote has no web address', async () => {
    const dir = path.join(folder, 'trial', 'sources');
    expect(await checkQuotes('trial/sources holds 3 notes with a quote each', dir, [])).toEqual({ problem: null, told: null });
    await rm(dir, { recursive: true });
    await mkdir(dir);
    await writeFile(path.join(dir, 'a.md'), 'Quote: The words of a person in a meeting.\n');
    expect(await checkQuotes(GOAL, dir, [])).toEqual({ problem: null, told: null });
  });
});

describe('a length in words', () => {
  it('is counted by code, and told either way', async () => {
    const goal = `${GOAL.slice(0, -1)} in 5 to 9 words.`;
    const facts = await checkFacts(goal, folder);
    expect(facts.ok).toBe(true);
    expect(facts.quotes).toContain('trial/report.md is 5 words long');
    await writeFile(path.join(folder, 'trial', 'report.md'), 'Too short.\n');
    expect((await checkFacts(goal, folder)).problems.join(' ')).toContain('trial/report.md is 2 words long, but the goal asks for 5 to 9.');
  });
});

describe('citations', () => {
  const goal = `${GOAL.slice(0, -1)} and cites every note by its number, like [1] to [3].`;
  it('names each number that is missing, and reads lists and ranges', async () => {
    expect((await checkFacts(goal, folder)).quotes).toContain('trial/report.md cites each of [1] to [3]');
    await writeFile(path.join(folder, 'trial', 'report.md'), 'The answer [1, 3].\n');
    expect((await checkFacts(goal, folder)).problems).toEqual(['trial/report.md does not cite [2].']);
    await writeFile(path.join(folder, 'trial', 'report.md'), 'The answer [1–3].\n');
    expect((await checkFacts(goal, folder)).ok).toBe(true);
    expect((await checkFacts(GOAL, folder)).quotes.join(' ')).not.toContain('cites');
  });
});

describe('quotes from a PDF', () => {
  beforeEach(() => mkdir(path.join(folder, 'pdf'), { recursive: true }));
  const pdf = (text: string) => [{ tool: 'fetch_page', text: `Report\nhttps://pages.example/pdf\n\n${text}` }];

  it('finds a quote whose words a PDF split at a line end with a hyphen, and one that runs over a page mark', async () => {
    const pages = pdf('[page 1]\nLight paving stays cooler than dark and the heat-\nwave of the summer.\n\n[page 2]\nShade trees cool the street and the air.');
    await writeFile(path.join(folder, 'pdf', 'note.md'), 'Title: Report\nURL: https://pages.example/pdf\nQuote: Light paving stays cooler than dark and the heatwave of the summer.\nPoint: It helps.\n');
    expect((await checkQuotes(GOAL, path.join(folder, 'pdf'), pages)).problem).toBeNull();
    await writeFile(path.join(folder, 'pdf', 'note.md'), 'Title: Report\nURL: https://pages.example/pdf\nQuote: the summer. Shade trees cool the street.\nPoint: It helps.\n');
    expect((await checkQuotes(GOAL, path.join(folder, 'pdf'), pages)).problem).toBeNull();
  });

  it('drops a soft hyphen on either side, and never accepts words the page does not hold', async () => {
    const pages = pdf('The informa\u00ad\ntion shows that shade-\ntrees cool the street.');
    await writeFile(path.join(folder, 'pdf', 'note.md'), 'Title: Report\nURL: https://pages.example/pdf\nQuote: The information shows that shade trees cool the street.\nPoint: It helps.\n');
    expect((await checkQuotes(GOAL, path.join(folder, 'pdf'), pages)).problem).toBeNull();
    await writeFile(path.join(folder, 'pdf', 'note.md'), 'Title: Report\nURL: https://pages.example/pdf\nQuote: The informations show that shade trees cool the street.\nPoint: It helps.\n');
    expect((await checkQuotes(GOAL, path.join(folder, 'pdf'), pages)).problem).toContain('note.md');
  });
});
