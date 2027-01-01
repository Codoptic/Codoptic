import { describe, expect, it } from 'vitest';
import { googleTools } from '../../tic/connectors/google';
import type { TicTool, ToolContext } from '../../tic/tool';
import { readSlides } from '../office';
import { sheetModel } from '../engineFiles';
import { fakeSecrets, standIn, TODAYS_STORED_FORM } from './standIn';

const ctx: ToolContext = { ticId: 'test', via: 'mac' };
const ON = { gmail: true, calendar: true, drive: true, docs: true, sheets: true, slides: true, files: true };

function setup() {
  const net = standIn();
  const deps = { fetch: net.fetch, secrets: fakeSecrets({ ...TODAYS_STORED_FORM }), timeoutMs: 5_000, now: () => net.seen.at(-1)?.at ?? 0 };
  const tools = googleTools(true, deps, ON as never);
  const tool = (name: string): TicTool => {
    const found = tools.find((t) => t.spec.name === name);
    if (!found) throw new Error(`no tool ${name}`);
    return found;
  };
  return { net, tools, tool, deps };
}

describe('reading order: Docs', () => {
  it('a document with a header, a bullet, a table and tabs comes out in reading order, tabs in order with their children', async () => {
    const { tool } = setup();
    const out = (await tool('docs_read').run({ id: 'd2' }, ctx)).text;
    const at = (words: string) => out.indexOf(words);
    expect(at('Header: Company Confidential')).toBeGreaterThanOrEqual(0);
    expect(at('Header: Company Confidential')).toBeLessThan(at('# Summary'));
    expect(out).toContain('- First point');
    expect(out).toContain('Item | Cost\nRent | 1200');
    expect(at('# Summary')).toBeLessThan(at('## Detail'));
    expect(at('## Detail')).toBeLessThan(at('# Appendix'));
    expect(at('Deep note')).toBeGreaterThan(at('## Detail'));
    expect(at('Last tab')).toBeGreaterThan(at('Deep note'));
  });

  it('a long document is cut, and the answer says how much was cut', async () => {
    const { tool, net } = setup();
    expect(net.bigText.length).toBeGreaterThan(1_000_000);
    const out = await tool('docs_read').run({ id: 'big' }, ctx);
    expect(out.text).toContain('[Cut: showing characters 1 to 20,000 of');
    expect(out.text.length).toBeLessThan(21_000);
  });
});

describe('reading order: Sheets', () => {
  it('a sheet with several tabs names them, keeps dates as typed, and says when a full window of rows was cut, and the next row to read (A7)', async () => {
    const { tool } = setup();
    const out = (await tool('sheets_read').run({ id: 's2' }, ctx)).text;
    expect(out).toContain('tabs: Ledger, Dates');
    expect(out).toContain('row 1\t1\t03/01/2027');
    expect(out).toContain('[Cut: showing rows 1 to 1000. To read on, call this again with row 1001.]');
  });

  it('a named tab is read instead of the first', async () => {
    const { tool } = setup();
    const out = (await tool('sheets_read').run({ id: 's1', sheet: 'Feb' }, ctx)).text;
    expect(out).toContain('Feb');
    expect(out).toContain('Rent\t1200');
  });
});

describe('reading order: Slides', () => {
  it('slides with groups and tables come out top to bottom, with the group’s text and table in its place', async () => {
    const { net } = setup();
    const deck = await readSlides({ fetch: net.fetch, secrets: fakeSecrets({ ...TODAYS_STORED_FORM }), now: () => 0, ttlMs: 1, timeoutMs: 5000 } as never, {}, 'p2');
    expect(deck.slides[0]).toBe('Title words\nGrouped note\nA | B\nFooter words');
  });
});

describe('writing to files', () => {
  it('making a document, sheet or deck does not ask in Tic; the write calls go to Google with drive.file', async () => {
    const { tool, net } = setup();
    expect(tool('make_doc').describe({ title: 'Plan', paragraphs: ['Hi'] }).kind).toBe('change');
    expect(tool('make_sheet').describe({ title: 'T', rows: [] }).kind).toBe('change');
    expect(tool('make_slides').describe({ title: 'T', slides: [] }).kind).toBe('change');
    // A4: the document is a real Word file from the engine, uploaded and converted to a Google Doc; the answer gives its link.
    const made = await tool('make_doc').run({ title: 'Plan', paragraphs: ['First', 'Second'] }, ctx);
    expect(made.text).toContain('https://docs.google.com/document/d/uploaded-1/edit');
    const write = net.writes.find((w) => w.kind === 'upload')!;
    expect(write.body).toContain('application/vnd.google-apps.document');
    expect(write.body).toContain('PK\u0003\u0004');
  });

  it('append puts the text after what is there, and replace reports the count Google gives', async () => {
    const { tool, net } = setup();
    await tool('append_doc').run({ id: 'new-doc', text: 'Tail' }, ctx);
    expect(net.writes.at(-1)!.body).toContain('"index":11');
    expect(await tool('replace_doc_text').run({ id: 'new-doc', find: 'old', replace: 'new' }, ctx)).toMatchObject({ text: 'Replaced 2 matches.' });
  });

  it('a cell that starts with = stays text; a number written as text becomes a number (A4, model level)', () => {
    const model = sheetModel('Totals', [['Item', 'Cost'], ['=SUM(B2:B3)', '1200']]) as { sheets: Array<{ rows: unknown[][] }> };
    expect(model.sheets[0]!.rows[0]).toEqual(['=SUM(B2:B3)', 1200]);
  });

  it('a sheet is uploaded as a Google Sheet, converted from a real workbook', async () => {
    const { tool, net } = setup();
    await tool('make_sheet').run({ title: 'Totals', rows: [['Item', 'Cost'], ['Paper', '1200']] }, ctx);
    const write = net.writes.find((w) => w.kind === 'upload')!;
    expect(write.body).toContain('application/vnd.google-apps.spreadsheet');
  });

  it('a range with characters outside A1 notation is refused without a call to Google', async () => {
    const { tool, net } = setup();
    const out = await tool('write_sheet_cells').run({ id: 'new-sheet', range: "A1;DROP", rows: [['x']] }, ctx);
    expect(out.failed).toBe(true);
    expect(net.writes.filter((w) => w.kind === 'sheets')).toHaveLength(0);
  });

  it('a new deck is uploaded as a real presentation and converted; the slides come from the engine (A3, A4)', async () => {
    const { tool, net } = setup();
    const out = await tool('make_slides').run({ title: 'Deck', slides: ['One', 'Two'] }, ctx);
    expect(out.text).toContain('https://docs.google.com/document/d/uploaded-1/edit');
    const body = net.writes.find((w) => w.kind === 'upload')!.body;
    expect(body).toContain('application/vnd.google-apps.presentation');
    expect(net.writes.filter((w) => w.kind === 'slides')).toHaveLength(0);
  });

  it('the writing switch is off by default and is the only way the writing tools are offered', () => {
    const deps = { secrets: fakeSecrets({ ...TODAYS_STORED_FORM }), fetch: standIn().fetch };
    expect(googleTools(true, deps).map((t) => t.spec.name)).not.toContain('make_doc');
    expect(googleTools(true, deps, { files: true }).map((t) => t.spec.name)).toContain('make_doc');
    expect(googleTools(true, deps, { files: false, docs: true }).map((t) => t.spec.name)).not.toContain('make_doc');
  });
});
