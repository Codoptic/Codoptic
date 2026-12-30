import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { recipeToDocument } from '../recipes';
import { createDocument } from '../index';

/** Invented minutes: one item with two paragraphs of discussion. */
const minutes = {
  recipe: 'minutes',
  title: 'Committee minutes (invented)',
  meeting: 'Garden committee',
  date: '12 January 2027',
  items: [{ heading: 'Grant', discussion: ['The grant form was reviewed.', 'Two quotes were received.'] }],
};

/** The body paragraphs in order, each as its visible text ('' for a spacer paragraph) and its XML. */
async function bodyParagraphs(file: string): Promise<{ text: string; xml: string }[]> {
  const zip = await unzipper.Open.buffer(await readFile(file));
  const xml = (await zip.files.find((f) => f.path === 'word/document.xml')?.buffer())?.toString('utf8') ?? '';
  const paras = xml.match(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g) ?? [];
  return paras.map((p) => ({ text: [...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(''), xml: p }));
}

describe('minutes paragraph spacing', () => {
  it('leaves one paragraph gap between two paragraphs of the same item', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'minutes-gap-'));
    const doc = recipeToDocument(minutes);
    if (!doc.ok) throw new Error(doc.errors.join('; '));
    const r = await createDocument(doc.document, dir, 'minutes-gap');
    expect(r.ok).toBe(true);
    const paras = await bodyParagraphs(r.path!);
    const first = paras.findIndex((p) => p.text === 'The grant form was reviewed.');
    const second = paras.findIndex((p) => p.text === 'Two quotes were received.');
    expect(first).toBeGreaterThan(-1);
    expect(second).toBe(first + 1);
    // The paragraph gap is the spacing after the first paragraph. A spacer paragraph between them would add a second gap.
    expect(paras.slice(first + 1, second).filter((p) => p.text === '' )).toHaveLength(0);
  }, 120_000);
});
