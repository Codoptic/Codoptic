/**
 * Every line of each sample document is on a slide or in the speaker notes of the drawn file. A line the drawing leaves out fails here,
 * so no words are lost without a trace.
 */
import { describe, expect, it } from 'vitest';
import unzipper from 'unzipper';
import { codesignSlides } from '../codesignSlides';
import type { DocumentModel, Page } from '../model';
import { typicalDeck, hardDeck, grantDeck, typicalFlyer, littleFlyer } from './round11Specs';

const SAMPLES: Array<[string, DocumentModel]> = [
  ['deck-typical', typicalDeck],
  ['deck-hard', hardDeck],
  ['deck-grant-12', grantDeck],
  ['flyer-typical', typicalFlyer],
  ['flyer-little', littleFlyer],
];

/** Every line of words a page gives, as the page writes it. */
function linesOf(doc: DocumentModel, page: Page): string[] {
  const out = [page.title ?? ''];
  for (const b of page.blocks) {
    if (b.type === 'text') out.push(b.text);
    else if (b.type === 'bullets') out.push(...b.items);
    else if (b.type === 'quote') out.push(b.text, b.by ?? '');
    else if (b.type === 'stat') out.push(b.value, b.label);
    else if (b.type === 'table') out.push(...b.header, ...b.rows.flat().map(String));
    else if (b.type === 'chart') out.push(...b.categories, ...(b.series[0]?.values ?? []).map(String));
  }
  if (page.notes) out.push(page.notes);
  void doc;
  return out.map((l) => l.trim()).filter(Boolean);
}

const decode = (s: string): string => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const norm = (s: string): string => decode(s).replace(/\s+/g, ' ').trim().toLowerCase();

describe('every line of a sample document is on a slide or in the speaker notes', () => {
  for (const [name, doc] of SAMPLES) {
    it(`keeps every line of ${name}`, async () => {
      const out = await codesignSlides(doc, new Map());
      expect(out.ok).toBe(true);
      if (!out.ok) return;
      const zip = await unzipper.Open.buffer(out.bytes);
      const parts = await Promise.all(zip.files
        .filter((f) => /^ppt\/(slides|notesSlides|charts)\/[^/]+\.xml$/.test(f.path))
        .map(async (f) => (await f.buffer()).toString('utf8')));
      const text = norm(parts.map((x) => x.replace(/<[^>]+>/g, ' ')).join('\n'));
      const missing = (doc.pages ?? []).flatMap((page) => linesOf(doc, page)).filter((line) => !text.includes(norm(line)));
      expect(missing, `lines not in the file: ${missing.join(' | ')}`).toEqual([]);
    }, 600_000);
  }
});
