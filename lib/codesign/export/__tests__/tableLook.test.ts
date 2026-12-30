/**
 * A slide table reads as the rest of the deck: its cells use the body font, at 14 points for up to eight rows and 12 points
 * for nine or more. The header is bold, and a column of figures reads right with its header.
 */
import { describe, expect, it } from 'vitest';
import unzipper from 'unzipper';
import { fillLayout } from '../../layouts/fill';
import { newDesign } from '../../template';
import type { Board, Design } from '../../types';
import { exportPptx } from '../pptx';

interface Cell { text: string; sz: number; bold: boolean; font: string; align: string }

async function tableCells(columns: string[], rows: string[][]): Promise<Cell[]> {
  const r = fillLayout('slide-table', {
    theme: 'plain-corporate',
    size: 'slide',
    content: { kicker: 'Money', title: 'Costs', table: { columns, rows }, source: '' },
  });
  if (!r.ok) throw new Error(r.errors.join(' | '));
  const b: Board = { id: 'board', name: 'slide-table', page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
  const design: Design = { ...newDesign('native', 'slide-table', 'empty', 0), boards: [b], tokens: r.tokens.map((t) => ({ ...t })) };
  const { bytes } = await exportPptx(design, ['board']);
  const zip = await unzipper.Open.buffer(bytes);
  const xml = (await zip.files.find((x) => x.path === 'ppt/slides/slide1.xml')!.buffer()).toString('utf8');
  const table = xml.match(/<a:tbl>[\s\S]*?<\/a:tbl>/)?.[0] ?? '';
  return (table.match(/<a:tc>[\s\S]*?<\/a:tc>/g) ?? []).map((tc) => {
    const run = tc.match(/<a:rPr([^>]*)>/)?.[1] ?? '';
    return {
      text: [...tc.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(''),
      sz: Number(/sz="(\d+)"/.exec(run)?.[1] ?? 0),
      bold: /b="1"/.test(run),
      font: /<a:latin typeface="([^"]+)"/.exec(tc)?.[1] ?? '',
      align: /algn="(\w+)"/.exec(tc)?.[1] ?? 'l',
    };
  });
}

const rowsOf = (n: number) => Array.from({ length: n }, (_, i) => [`Item ${i + 1}`, `Crew ${i + 1}`, `$${(i + 1) * 100}`]);

describe('a slide table reads as the rest of the deck', () => {
  it('sets every cell in the body font, not a serif stack', async () => {
    const cells = await tableCells(['Item', 'Owner', 'Cost'], rowsOf(3));
    expect(cells.length).toBe(12);
    for (const c of cells) expect(c.font).toBe('Arial');
  }, 240_000);

  it('uses 14 points for up to eight rows and bold for the header', async () => {
    const cells = await tableCells(['Item', 'Owner', 'Cost'], rowsOf(8));
    const header = cells.slice(0, 3);
    const body = cells.slice(3);
    for (const c of header) expect(c.bold).toBe(true);
    for (const c of body) expect(c.sz).toBe(1400);
  }, 240_000);

  it('uses 12 points when a table has nine rows', async () => {
    const cells = await tableCells(['Item', 'Owner', 'Cost'], rowsOf(9));
    for (const c of cells.slice(3)) expect(c.sz).toBe(1200);
  }, 240_000);

  it('reads a table of up to four rows at 18 points, so a short table is not lost', async () => {
    const cells = await tableCells(['Item', 'Owner', 'Cost'], rowsOf(2));
    for (const c of cells.slice(3)) expect(c.sz).toBe(1800);
  }, 240_000);

  it('reads a column of figures right, header included', async () => {
    // A blank figure does not turn the column left: the header and the figure still read right.
    const cells = await tableCells(['Item', 'Owner', 'Cost'], [['Beds', 'Crew one', '$7,200'], ['Tank', 'Crew two', '']]);
    const byText = (t: string) => cells.find((c) => c.text === t)!;
    expect(byText('Cost').align).toBe('r');
    expect(byText('$7,200').align).toBe('r');
    expect(byText('Owner').align).toBe('l');
    expect(byText('Crew one').align).toBe('l');
  }, 240_000);
});
