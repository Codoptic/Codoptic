import { describe, expect, it } from 'vitest';
import unzipper from 'unzipper';
import { codesignSlides } from '../codesignSlides';
import type { DocumentModel } from '../model';
import { hardDeck } from './round11Specs';

/** The text of every slide in a PowerPoint file, in slide order. */
async function slideTexts(bytes: Buffer): Promise<string[]> {
  const zip = await unzipper.Open.buffer(bytes);
  const names = zip.files.map((f) => f.path).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  return Promise.all(names.map(async (n) => {
    const xml = (await zip.files.find((f) => f.path === n)!.buffer()).toString('utf8');
    return [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(' | ');
  }));
}

describe('round 11 look fixes', () => {
  it('does not repeat a long cover title as its subtitle', async () => {
    const title = 'Ōmori Eastern Riverside Community Vegetable Co-operative Renewal Programme';
    const doc: DocumentModel = { ...hardDeck, pages: [{ title, blocks: [{ type: 'text', text: '' }] }, ...hardDeck.pages!.slice(1)] };
    const out = await codesignSlides(doc, new Map(), { check: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const [cover] = await slideTexts(out.bytes);
    // The title is drawn once, shortened to fit, and the words cut from its end are shown once more as a line, never the whole title twice.
    expect(cover!.split('Ōmori Eastern').length - 1).toBe(1);
    expect(cover!).toContain('Programme');
  }, 120_000);

  it('states the takeaway of a chart from its figures instead of repeating the page title', async () => {
    const doc: DocumentModel = { kind: 'deck', title: 'Garden plan', theme: 'plain', pages: [
      { title: 'Garden plan', blocks: [{ type: 'text', text: 'An invented plan, amounts in $' }] },
      { title: 'Cost by item', blocks: [{ type: 'chart', kind: 'bar', categories: ['Beds', 'Tank', 'Shed'], series: [{ name: 'Cost', values: [7200, 3100, 2400] }] }] },
    ] };
    const out = await codesignSlides(doc, new Map(), { check: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const texts = await slideTexts(out.bytes);
    const chart = texts.find((t) => t.includes('Cost by item'))!;
    expect(chart).toContain('Beds is the largest at $7,200');
    expect(chart.split('Cost by item').length - 1).toBe(1);
  }, 120_000);

  it('writes a quote badge from the name only, without the place after the comma', async () => {
    const doc: DocumentModel = { kind: 'deck', title: 'Garden plan', theme: 'plain', pages: [
      { title: 'Garden plan', blocks: [{ type: 'text', text: 'An invented plan' }] },
      { blocks: [{ type: 'quote', text: 'Worth a great deal to us.', by: 'Invented Resident, Maple Street' }] },
    ] };
    const out = await codesignSlides(doc, new Map(), { check: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const texts = await slideTexts(out.bytes);
    const quote = texts.find((t) => t.includes('Worth a great deal'))!;
    expect(quote).toContain('| IR |');
    expect(quote).not.toContain('IRM');
  }, 120_000);

  it('keeps a stat figure on its page when its label is too long for the figure layout', async () => {
    const doc: DocumentModel = { kind: 'deck', title: 'Garden plan', theme: 'plain', pages: [
      { title: 'Garden plan', blocks: [{ type: 'text', text: 'An invented plan' }] },
      { title: 'Four hundred households, no garden', blocks: [{ type: 'stat', value: '412', label: 'households within 500 metres of the vacant lot' }] },
    ] };
    const out = await codesignSlides(doc, new Map(), { check: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const texts = await slideTexts(out.bytes);
    expect(texts.some((t) => t.includes('412') && t.includes('vacant lot'))).toBe(true);
  }, 120_000);

  it('splits a ten-row table under a title of more than two lines into two slides with the header repeated', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => [`Supplier ${i + 1}`, `$${(i + 1) * 100}`]);
    const doc: DocumentModel = { kind: 'deck', title: 'Garden plan', theme: 'plain', pages: [
      { title: 'Garden plan', blocks: [{ type: 'text', text: 'An invented plan' }] },
      { title: 'Ten suppliers and their quotes for the whole invented garden build across the season', blocks: [{ type: 'table', header: ['Supplier', 'Quote'], rows }] },
    ] };
    const out = await codesignSlides(doc, new Map(), { check: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const texts = await slideTexts(out.bytes);
    const tableSlides = texts.filter((t) => t.includes('Supplier 1') || t.includes('Supplier 10'));
    expect(tableSlides.length).toBe(2);
    expect(tableSlides.every((t) => t.includes('Quote'))).toBe(true);
    // Every row is in the file, not left out to a text slide: the rows of the second slide are the last five.
    for (let i = 1; i <= 10; i += 1) expect(texts.join(' ')).toContain(`Supplier ${i} | $${i * 100}`);
  }, 120_000);

  it('keeps a quote page\'s title and quote on the page, not left out to a note', async () => {
    const doc: DocumentModel = { kind: 'deck', title: 'Garden plan', theme: 'plain', pages: [
      { title: 'Garden plan', blocks: [{ type: 'text', text: 'An invented plan' }] },
      { title: 'A neighbour speaks', blocks: [{ type: 'quote', text: 'Worth a great deal to us.', by: 'Invented Resident, Maple Street' }] },
    ] };
    const out = await codesignSlides(doc, new Map(), { check: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.notes.join(' ')).not.toContain('Left out');
    const texts = await slideTexts(out.bytes);
    expect(texts.some((t) => t.includes('A neighbour speaks') && t.includes('Worth a great deal'))).toBe(true);
  }, 120_000);

  it('keeps a flyer\'s figure line on the flyer, not left out to a note', async () => {
    const doc: DocumentModel = { kind: 'poster', title: 'Spring Seed Swap', poster: { size: 'A4', orientation: 'portrait' }, theme: 'field', pages: [
      { title: 'Spring Seed Swap', blocks: [{ type: 'text', text: 'Bring seeds, take seeds.' }, { type: 'bullets', items: ['10 am: welcome', '11 am: talk', '12 pm: lunch', '1 pm: seedling'] }, { type: 'stat', value: 'Free entry', label: 'Saturday 14 September, Maple Street Hall' }] },
    ] };
    const out = await codesignSlides(doc, new Map(), { check: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.notes.join(' ')).not.toContain('Left out');
    const texts = await slideTexts(out.bytes);
    expect(texts.some((t) => t.includes('Free entry') && t.includes('Maple Street Hall'))).toBe(true);
  }, 120_000);
});
