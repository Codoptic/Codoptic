/**
 * A table on a slide is a real PowerPoint table, so a person can edit its cells: its words sit in a:tbl, not in loose
 * text boxes, one cell per table cell.
 */
import { describe, expect, it } from 'vitest';
import unzipper from 'unzipper';
import { fillLayout } from '../../layouts/fill';
import { newDesign } from '../../template';
import type { Board, Design } from '../../types';
import { exportPptx } from '../pptx';

async function slideXml(bytes: Buffer): Promise<string> {
  const zip = await unzipper.Open.buffer(bytes);
  const f = zip.files.find((x) => x.path === 'ppt/slides/slide1.xml')!;
  return (await f.buffer()).toString('utf8');
}

describe('a slide table is a native PowerPoint table', () => {
  it('writes the cells into a:tbl with their words', async () => {
    const r = fillLayout('slide-table', {
      theme: 'plain-corporate',
      size: 'slide',
      content: { kicker: 'Money', title: 'Costs', table: { columns: ['Item', 'Owner', 'Cost'], rows: [['Beds', 'Crew one', '$7,200'], ['Tank', 'Crew two', '$2,400']] }, source: '' },
    });
    if (!r.ok) throw new Error(r.errors.join(' | '));
    const b: Board = { id: 'board', name: 'slide-table', page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
    const design: Design = { ...newDesign('native', 'slide-table', 'empty', 0), boards: [b], tokens: r.tokens.map((t) => ({ ...t })) };
    const { bytes } = await exportPptx(design, ['board']);
    const xml = await slideXml(bytes);
    const table = xml.match(/<a:tbl>[\s\S]*?<\/a:tbl>/)?.[0] ?? '';
    expect(table).not.toBe('');
    for (const word of ['Item', 'Owner', 'Cost', 'Beds', 'Crew one', '$7,200', 'Tank', 'Crew two', '$2,400']) expect(table).toContain(word);
    expect(table.match(/<a:tc>/g)?.length).toBe(9);
  }, 240_000);
});
