import { describe, expect, it } from 'vitest';
import unzipper from 'unzipper';
import { codesignSlides } from '../codesignSlides';
import type { DocumentModel } from '../model';

const rows = Array.from({ length: 9 }, (_, i) => [`Invented week ${i + 1}`, `Invented task ${i + 1}`, `$${(i + 1) * 100}`]);
const nine: DocumentModel = { kind: 'deck', title: 'Schedule (invented)', theme: 'plain', pages: [
  { title: 'Schedule (invented)', blocks: [{ type: 'text', text: 'Invented cover' }] },
  { title: 'Season plan', blocks: [{ type: 'table', header: ['Week', 'Task', 'Cost'], rows }] },
] };

async function slidesWith(file: Buffer, word: string): Promise<number> {
  const zip = await unzipper.Open.buffer(file);
  const parts = await Promise.all(zip.files.filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f.path)).map(async (f) => (await f.buffer()).toString('utf8')));
  return parts.filter((x) => x.includes(word)).length;
}

describe('a table of up to ten rows', () => {
  it('stays on one slide with its header, when nine rows are given', async () => {
    const r = await codesignSlides(nine, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(await slidesWith(r.bytes, 'Invented week 1')).toBe(1);
    expect(await slidesWith(r.bytes, 'Invented week 9')).toBe(1);
    expect(await slidesWith(r.bytes, 'Week')).toBe(1);
  }, 240_000);
});
