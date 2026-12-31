import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDocument } from '../index';
import { writeBrief } from '../brief';
import { countPagesOfBytes } from '../pages';
import type { DocumentModel } from '../model';
import { SOFFICE_CANDIDATES } from '../render';

const HAS_SOFFICE = SOFFICE_CANDIDATES.some((p) => existsSync(p));  // LibreOffice is missing on Linux: these run on the Mac only.

/** An invented brief with a contact box in its notes; the notes grow one sentence at a time in the test below. */
const briefWithNotes = (notes: string): DocumentModel => ({
  kind: 'report',
  form: 'brief',
  title: 'Garden brief (invented)',
  theme: 'editorial',
  pages: [{
    title: 'The case in one page',
    blocks: [
      { type: 'text', text: 'A shared garden pays for itself in its second year.' },
      { type: 'stat', value: '$12,400', label: 'Total first year' },
      { type: 'heading', text: 'Why now', level: 2 },
      { type: 'text', text: 'Demand has grown this year and the waiting list is long.' },
      { type: 'bullets', items: ['Forty households are waiting', 'The grant closes in March'] },
    ],
    notes,
  }],
});

describe('one-page brief that runs over', () => {
  // Page counts come from LibreOffice's PDF, so this runs only where LibreOffice is installed (the Mac).
  it.skipIf(!HAS_SOFFICE)('draws a brief that runs a little over one page on one page, by tightening it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'brief-tight-'));
    // Find the fewest notes sentences whose first draw runs onto a second page: a brief that runs over by the least.
    // The count doubles until it overflows, then halves in on the first overflowing count.
    const notesOf = (n: number) => Array.from({ length: n }, (_, k) => `Note ${k + 1}: invented words for the notes box.`).join(' ');
    const overflows = async (n: number) => (await countPagesOfBytes(await writeBrief(briefWithNotes(notesOf(n)), new Map()), 'docx')) === 2;
    let lo = 0;
    let hi = 0;
    for (let n = 60; n <= 1920; n *= 2) {
      if (await overflows(n)) { hi = n; break; }
      lo = n;
    }
    expect(hi).toBeGreaterThan(0);
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (await overflows(mid)) hi = mid;
      else lo = mid;
    }
    const overflow: DocumentModel = briefWithNotes(notesOf(hi));
    const r = await createDocument(overflow, dir, 'brief-tight');
    expect(r.ok).toBe(true);
    expect(await countPagesOfBytes(await readFile(r.path!), 'docx')).toBe(1);
  }, 300_000);
});
