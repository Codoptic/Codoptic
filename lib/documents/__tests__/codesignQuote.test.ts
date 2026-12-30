import { describe, expect, it } from 'vitest';
import unzipper from 'unzipper';
import { codesignSlides, slidePlans, splitQuote } from '../codesignSlides';
import type { DocumentModel } from '../model';
import type { Page } from '../model';

/** Invented quotes: the words and the person come as text, one line or two. */
const oneLine: Page = { title: 'Feedback', blocks: [{ type: 'text', text: '"The tank saves more water than we expected." Jane Citizen' }] };
const twoLines: Page = { title: 'Feedback', blocks: [{ type: 'text', text: '"The tank saves more water\nthan we expected."\n— Jane Citizen' }] };

function quotePlan(page: Page) {
  return slidePlans(page, 2, 'Site facts (invented)').find((p) => p.layout === 'slide-quote-initials');
}

describe('a quote with a person after it', () => {
  it('is split into the words and the name, on one line', () => {
    expect(splitQuote(oneLine.blocks[0]!.type === 'text' ? oneLine.blocks[0]!.text : '')).toEqual({ quote: 'The tank saves more water than we expected.', by: 'Jane Citizen' });
  });

  it('uses slide-quote-initials with the name apart from the words, on one line', () => {
    const plan = quotePlan(oneLine);
    expect(plan).toBeDefined();
    const c = plan!.content as { quote: string; name: string };
    expect(c.name).toBe('Jane Citizen');
    expect(c.quote).not.toContain('Jane Citizen');
  });

  it('uses slide-quote-initials with the name apart from the words, when the words are on two lines', () => {
    const plan = quotePlan(twoLines);
    expect(plan).toBeDefined();
    const c = plan!.content as { quote: string; name: string };
    expect(c.name).toBe('Jane Citizen');
    expect(c.quote).toContain('\n');
    expect(c.quote).not.toContain('Jane Citizen');
  });
});

describe('a two-line quote is drawn as a quote with its name', () => {
  it('keeps the words and the name on the slide and leaves nothing out', async () => {
    const deck: DocumentModel = { kind: 'deck', title: 'Feedback (invented)', theme: 'plain', pages: [
      { title: 'Feedback (invented)', blocks: [{ type: 'text', text: 'Invented cover' }] },
      twoLines,
    ] };
    const r = await codesignSlides(deck, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.notes.join(' ')).not.toMatch(/Left out/);
    const zip = await unzipper.Open.buffer(r.bytes);
    const xml = (await Promise.all(zip.files.filter((f) => /^ppt\/slides\/slide2\.xml$/.test(f.path)).map(async (f) => (await f.buffer()).toString('utf8')))).join('\n');
    expect(xml).toContain('Jane Citizen');
    expect(xml).toContain('than we expected.');
  }, 240_000);
});
