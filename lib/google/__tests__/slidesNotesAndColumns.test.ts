/**
 * Slides reading: speaker notes and picture descriptions are read, and a sheet wider than ZZ says it is cut (Piece 1, points 3).
 * Fetch is a fake that answers with the shapes Google's Slides and Sheets APIs give; nothing leaves this test.
 */
import { describe, expect, it } from 'vitest';
import { googleTools } from '../../tic/connectors/google';
import type { TicTool, ToolContext } from '../../tic/tool';
import { fakeSecrets, TODAYS_STORED_FORM } from './standIn';

const ctx: ToolContext = { ticId: 'test', via: 'mac' };
const ON = { gmail: true, calendar: true, drive: true, docs: true, sheets: true, slides: true, files: true };

function fakeGoogle(routes: Record<string, unknown>) {
  const fetch = async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    // The sign-in refresh is answered the way Google answers it; the calls below it are the routes given.
    if (url.origin === 'https://oauth2.googleapis.com' && url.pathname === '/token') return new Response(JSON.stringify({ access_token: 'access-1', expires_in: 3600, scope: 'granted' }), { status: 200, headers: { 'content-type': 'application/json' } });
    const key = `${url.host}${url.pathname}`;
    const hit = Object.keys(routes).find((k) => key.startsWith(k));
    if (!hit) return new Response(JSON.stringify({ error: { code: 404, message: 'not in the fake' } }), { status: 404, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify(routes[hit]), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const deps = { fetch: fetch as unknown as typeof globalThis.fetch, secrets: fakeSecrets({ ...TODAYS_STORED_FORM }), timeoutMs: 5_000, now: () => 1_800_000_000_000 };
  const tool = (name: string): TicTool => {
    const found = googleTools(true, deps, ON as never).find((t) => t.spec.name === name);
    if (!found) throw new Error(`no tool ${name}`);
    return found;
  };
  return { tool };
}

const deck = {
  title: 'Board',
  slides: [
    {
      pageElements: [
        { transform: { translateX: 0, translateY: 0 }, shape: { text: { textElements: [{ textRun: { content: 'Opening title\n' } }] } } },
        { transform: { translateX: 0, translateY: 400 }, image: { contentUrl: 'https://example.com/x.png' }, description: 'Bar chart of sales by region' },
        { transform: { translateX: 0, translateY: 500 }, image: { contentUrl: 'https://example.com/y.png' } },
      ],
      slideProperties: {
        notesPage: {
          pageElements: [
            { shape: { placeholder: { type: 'SLIDE_IMAGE' } } },
            { shape: { placeholder: { type: 'BODY' }, text: { textElements: [{ textRun: { content: 'Say the revenue figure first.\n' } }] } } },
          ],
        },
      },
    },
    { pageElements: [{ shape: { text: { textElements: [{ textRun: { content: 'Second slide\n' } }] } } }], slideProperties: { notesPage: { pageElements: [] } } },
  ],
};

describe('Slides reading', () => {
  it('speaker notes are read after their slide; a slide with none says nothing more', async () => {
    const out = (await fakeGoogle({ 'slides.googleapis.com/v1/presentations/p1': deck }).tool('slides_read').run({ id: 'p1' }, ctx)).text;
    expect(out).toContain('Speaker notes: Say the revenue figure first.');
    expect(out).not.toContain('Speaker notes: \n');
    expect(out.split('\n').filter((line) => line.startsWith('Slide 2')).length).toBe(1);
    expect(out).not.toContain('Speaker notes: Say the revenue figure first.\n' + 'Slide 2: Speaker');
  });

  it('a picture is named with its description, or as a picture with no description', async () => {
    const out = (await fakeGoogle({ 'slides.googleapis.com/v1/presentations/p1': deck }).tool('slides_read').run({ id: 'p1' }, ctx)).text;
    expect(out).toContain('[picture: Bar chart of sales by region]');
    expect(out).toContain('[picture: no description]');
  });
});

describe('Sheets reading: columns past ZZ', () => {
  it('a sheet wider than ZZ says that its columns past ZZ are not read, with the sheet’s own column count', async () => {
    const meta = { properties: { title: 'Wide' }, sheets: [{ properties: { title: 'Data', gridProperties: { rowCount: 20, columnCount: 800 } } }] };
    const values = { values: [['Name', 'Amount'], ['Pat', '12']] };
    const out = (await fakeGoogle({ 'sheets.googleapis.com/v4/spreadsheets/s1/values': values, 'sheets.googleapis.com/v4/spreadsheets/s1': meta }).tool('sheets_read').run({ id: 's1' }, ctx)).text;
    expect(out).toContain('[Cut: columns past ZZ are not read; the sheet has 800.]');
  });

  it('a sheet within ZZ has no column notice', async () => {
    const meta = { properties: { title: 'Small' }, sheets: [{ properties: { title: 'Data', gridProperties: { rowCount: 20, columnCount: 26 } } }] };
    const values = { values: [['Name'], ['Pat']] };
    const out = (await fakeGoogle({ 'sheets.googleapis.com/v4/spreadsheets/s2/values': values, 'sheets.googleapis.com/v4/spreadsheets/s2': meta }).tool('sheets_read').run({ id: 's2' }, ctx)).text;
    expect(out).not.toContain('columns past ZZ');
  });
});
