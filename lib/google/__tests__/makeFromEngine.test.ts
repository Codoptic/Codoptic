/**
 * Piece 1, points 1 and 2: make_doc, make_sheet and make_slides take the document engine's own shape (pages with blocks, themes,
 * several sheets, formulas as formulas); a picture is refused here; write_sheet_cells writes a person's formula as a formula and
 * everything else as text. The Google calls go to a recording fake; the uploaded bytes are checked as the engine's files.
 */
import { describe, expect, it } from 'vitest';
import { googleTools } from '../../tic/connectors/google';
import type { TicTool, ToolContext } from '../../tic/tool';
import { fakeSecrets, TODAYS_STORED_FORM } from './standIn';

const ctx: ToolContext = { ticId: 'test', via: 'mac' };
const ON = { gmail: true, calendar: true, drive: true, docs: true, sheets: true, slides: true, files: true };

interface Call { url: string; method: string; body: string }

function recorder() {
  const calls: Call[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'access-1', expires_in: 3600, scope: 'granted' }), { status: 200, headers: { 'content-type': 'application/json' } });
    const body = init?.body instanceof Uint8Array ? Buffer.from(init.body).toString('latin1') : String(init?.body ?? '');
    calls.push({ url, method: init?.method ?? 'GET', body });
    const answer = url.includes('/upload/drive/v3/files') ? { id: 'made-1', webViewLink: 'https://docs.google.com/document/d/made-1/edit' } : url.includes('values:batchUpdate') || url.includes('/values/') ? {} : {};
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const deps = { fetch: fetch as unknown as typeof globalThis.fetch, secrets: fakeSecrets({ ...TODAYS_STORED_FORM }), timeoutMs: 5_000, now: () => 1_800_000_000_000 };
  const tool = (name: string): TicTool => {
    const found = googleTools(true, deps, ON as never).find((t) => t.spec.name === name);
    if (!found) throw new Error(`no tool ${name}`);
    return found;
  };
  return { calls, tool };
}

describe('make_doc takes the engine’s pages', () => {
  it('a report with a heading, bullets, a table and a theme is made as a Word file converted to a Doc', async () => {
    const { calls, tool } = recorder();
    const out = await tool('make_doc').run({
      title: 'Plan',
      theme: 'editorial',
      pages: [{ blocks: [{ type: 'heading', text: 'Goals', level: 1 }, { type: 'bullets', items: ['One', 'Two'] }, { type: 'table', header: ['Item', 'Cost'], rows: [['Beds', 720]] }] }],
    }, ctx);
    expect(out.text).toContain('https://docs.google.com/document/d/made-1/edit');
    const upload = calls.find((c) => c.url.includes('/upload/drive/v3/files'))!;
    expect(upload.body).toContain('application/vnd.google-apps.document');
    expect(upload.body).toContain('PK'); // a Word file is a zip
  });

  it('a picture block is refused with the reason, and nothing is uploaded', async () => {
    const { calls, tool } = recorder();
    const out = await tool('make_doc').run({ title: 'Plan', pages: [{ blocks: [{ type: 'image', path: 'logo.png', alt: 'Logo' }] }] }, ctx);
    expect(out.failed).toBe(true);
    expect(out.text).toMatch(/picture cannot go into a Google file/);
    expect(calls.some((c) => c.url.includes('/upload/'))).toBe(false);
  });

  it('the old simple input still works', async () => {
    const { calls, tool } = recorder();
    await tool('make_doc').run({ title: 'Old', paragraphs: ['First', 'Second'] }, ctx);
    expect(calls.some((c) => c.url.includes('/upload/drive/v3/files'))).toBe(true);
  });
});

describe('make_sheet and make_slides take the engine’s sheets and pages', () => {
  it('several sheets, and a formula the person asked for, are made as the engine writes them', async () => {
    const { calls, tool } = recorder();
    const out = await tool('make_sheet').run({
      title: 'Budget',
      rows: [['Item', 'Cost'], ['Beds', 720], ['Soil', { formula: 'SUM(B2:B2)' }], ['Phone', '0412 345 678'], ['Note', '=SUM(B2:B3)']],
      sheets: [{ name: 'Notes', columns: [{ header: 'Line' }], rows: [['Ok']] }],
    }, ctx);
    expect(out.failed, out.text).toBeFalsy();
    const upload = calls.find((c) => c.url.includes('/upload/drive/v3/files'))!;
    expect(upload.body).toContain('application/vnd.google-apps.spreadsheet');
  });

  it('a deck can take pages of blocks after its slides', async () => {
    const { calls, tool } = recorder();
    await tool('make_slides').run({ title: 'Deck', slides: ['Opening'], pages: [{ layout: 'table', blocks: [{ type: 'table', header: ['A'], rows: [['1']] }] }] }, ctx);
    expect(calls.some((c) => c.url.includes('/upload/drive/v3/files'))).toBe(true);
  });

  it('a formula with nothing in it is refused by the engine’s own check', async () => {
    const { calls, tool } = recorder();
    const out = await tool('make_sheet').run({ title: 'Bad', rows: [['x'], [{ formula: '' }]] }, ctx);
    expect(out.failed).toBe(true);
    expect(calls.some((c) => c.url.includes('/upload/'))).toBe(false);
  });
});

describe('write_sheet_cells: a formula the person asked for is a formula; text is text', () => {
  it('text is written RAW, and the formula cell is written USER_ENTERED at its own cell', async () => {
    const { calls, tool } = recorder();
    await tool('write_sheet_cells').run({ id: 'sheet-1', range: 'Sheet1!B3', rows: [['Total', { formula: 'SUM(B1:B2)' }], ['=1+1', '0412']] }, ctx);
    const raw = calls.find((c) => c.url.includes('/values/') && c.url.includes('valueInputOption=RAW'))!;
    expect(raw.body).toContain('=1+1');
    expect(raw.body).toContain('0412');
    const formula = calls.find((c) => c.url.includes('values:batchUpdate'))!;
    expect(formula.body).toContain('USER_ENTERED');
    expect(formula.body).toContain('"range":"Sheet1!C3"');
    expect(formula.body).toContain('=SUM(B1:B2)');
  });

  it('a formula with no cell named in the range is refused', async () => {
    const { tool } = recorder();
    const out = await tool('write_sheet_cells').run({ id: 'sheet-1', range: 'Sheet1', rows: [[{ formula: 'SUM(A1:A2)' }]] }, ctx);
    expect(out.failed).toBe(true);
    expect(out.text).toMatch(/names a cell/);
  });
});
