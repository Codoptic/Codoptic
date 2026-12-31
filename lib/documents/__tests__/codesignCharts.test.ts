import { describe, expect, it } from 'vitest';
import unzipper from 'unzipper';
import { codesignSlides } from '../codesignSlides';
import type { DocumentModel } from '../model';

/** Invented deck with a bar chart of money and a line chart of spend. */
const deck: DocumentModel = { kind: 'deck', title: 'Garden costs (invented)', theme: 'plain', pages: [
  { title: 'Garden costs (invented)', blocks: [{ type: 'text', text: 'Invented cover' }] },
  { title: 'Cost by item', blocks: [{ type: 'chart', kind: 'bar', categories: ['Beds', 'Tank', 'Fence'], series: [{ name: 'Cost', values: [7200, 2400, 1800] }] }, { type: 'text', text: 'Beds cost most.' }] },
  { title: 'Budget', blocks: [{ type: 'chart', kind: 'line', categories: ['Jan', 'Feb', 'Mar'], series: [{ name: 'Spend', values: [1200, 3400, 2100] }] }, { type: 'text', text: 'Spend peaks in February.' }] },
] };

async function parts(file: Buffer): Promise<{ slides: string[]; charts: string[] }> {
  const zip = await unzipper.Open.buffer(file);
  const read = async (re: RegExp) => Promise.all(zip.files.filter((f) => re.test(f.path)).map(async (f) => (await f.buffer()).toString('utf8')));
  return { slides: await read(/^ppt\/slides\/slide\d+\.xml$/), charts: await read(/^ppt\/charts\/chart\d+\.xml$/) };
}

describe('charts are native PowerPoint charts', () => {
  it('writes each chart as an editable chart part with its numbers, not as a picture', async () => {
    const r = await codesignSlides(deck, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { slides, charts } = await parts(r.bytes);
    expect(charts.length).toBe(2);
    expect(slides.join('\n')).toContain('c:chart');
    const bar = charts.find((c) => c.includes('<c:barChart>'));
    const line = charts.find((c) => c.includes('<c:lineChart>'));
    expect(bar && line).toBeTruthy();
    // The numbers are in the chart, in the source's units, so a person can edit them in PowerPoint.
    for (const v of ['7200', '2400', '1800']) expect(bar!).toContain(`<c:v>${v}</c:v>`);
    for (const v of ['1200', '3400', '2100']) expect(line!).toContain(`<c:v>${v}</c:v>`);
    // One series has no legend.
    expect(bar!).not.toContain('<c:legend>');
    // The chart keeps its words: categories are in the file.
    expect(bar!).toContain('Beds');
    expect(line!).toContain('Feb');
  }, 240_000);
});
