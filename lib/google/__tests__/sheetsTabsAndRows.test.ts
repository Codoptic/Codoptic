/**
 * A7: a tab that is not there is said so, with the tabs that are; a cut is shown only when the rows that came back are a full window
 * (not the grid's count of empty rows); and the person or the model can read on from a row. Fetch is a fake: nothing real is called.
 */
import { describe, expect, it } from 'vitest';
import { googleTools } from '../../tic/connectors/google';
import type { ToolContext } from '../../tic/tool';
import { fakeSecrets, TODAYS_STORED_FORM } from './standIn';

const ctx: ToolContext = { ticId: 'code', via: 'mac' };

const SHEET_ID = 'sheet-id-1234';

/** A fake Google: the tabs, the grid size and the rows the values call returns. */
function fakeSheets(rows: string[][], gridRows = 1000) {
  const seen: string[] = [];
  const fetchImpl = async (url: string | URL | Request) => {
    const u = String(url);
    seen.push(u);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'token-from-fake', expires_in: 3600 });
    if (u.includes('/values/')) return json({ values: rows });
    return json({
      properties: { title: 'Plans' },
      sheets: [
        { properties: { title: 'Sheet1', gridProperties: { rowCount: gridRows } } },
        { properties: { title: 'Budget', gridProperties: { rowCount: gridRows } } },
      ],
    });
  };
  return { seen, fetch: fetchImpl as unknown as typeof fetch };
}

function sheetsRead(fake: ReturnType<typeof fakeSheets>) {
  const tool = googleTools(true, { fetch: fake.fetch, secrets: fakeSecrets({ ...TODAYS_STORED_FORM }), timeoutMs: 5_000 }, { sheets: true }).find((t) => t.spec.name === 'sheets_read');
  if (!tool) throw new Error('sheets_read is not offered');
  return tool;
}

describe('a sheet read says what is there', () => {
  it('a tab that is not there is named as missing, with the tabs that are', async () => {
    const fake = fakeSheets([['a', '1']]);
    const out = await sheetsRead(fake).run({ id: SHEET_ID, sheet: '2028' }, ctx);
    expect(out.failed).toBe(true);
    expect(out.text).toContain('There is no tab named “2028”');
    expect(out.text).toContain('The tabs are: Sheet1, Budget');
    expect(out.text).not.toContain('a\t1');
  });

  it('a small sheet on a 1000-row grid has no cut notice (the grid is not the data)', async () => {
    const fake = fakeSheets([['row 1', '1'], ['row 2', '2'], ['row 3', '3']], 1000);
    const out = await sheetsRead(fake).run({ id: SHEET_ID }, ctx);
    expect(out.text).not.toContain('Cut');
    expect(out.text).toContain('row 3\t3');
  });

  it('a full window of rows says it is cut and names the next row to read', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => [`row ${i + 1}`]);
    const fake = fakeSheets(rows, 5000);
    const out = await sheetsRead(fake).run({ id: SHEET_ID }, ctx);
    expect(out.text).toContain('[Cut: showing rows 1 to 1000. To read on, call this again with row 1001.]');
  });

  it('reading on from a row asks the sheet for that row onwards', async () => {
    const fake = fakeSheets([['row 1001']], 5000);
    await sheetsRead(fake).run({ id: SHEET_ID, row: 1001 }, ctx);
    const values = fake.seen.find((u) => u.includes('/values/'));
    expect(decodeURIComponent(values ?? '')).toContain('!A1001:ZZ2000');
  });
});
