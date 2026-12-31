import { describe, expect, it } from 'vitest';
import { codesignSlides } from '../codesignSlides';
import type { DocumentModel } from '../model';
import { checkDrawnFile } from '../../codesign/export/drawnCheck';

const rows = Array.from({ length: 10 }, (_, i) => [`Week ${i + 1} task`, `Team ${'ABCD'[i % 4]}`, `$${(i + 1) * 300}`]);
const deck: DocumentModel = { kind: 'deck', title: 'Garden plan (invented)', theme: 'plain', pages: [
  { title: 'Garden plan (invented)', blocks: [{ type: 'text', text: 'An invented plan' }] },
  { title: 'Schedule for the whole season of planting and harvest across the invented site', blocks: [{ type: 'table', header: ['Week task', 'Owner', 'Cost'], rows }] },
] };

describe('a ten-row table under a two-line title', () => {
  it('draws with no overlapping words and no words off the page', async () => {
    const out = await codesignSlides(deck, new Map());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.notes.join(' ')).not.toContain('still has');
    expect(await checkDrawnFile(new Uint8Array(out.bytes), 'table.pptx')).toEqual([]);
  }, 170_000);
});
