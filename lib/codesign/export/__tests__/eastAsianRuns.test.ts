import { describe, expect, it } from 'vitest';
import { eastAsianRuns } from '../pptx';
import type { DocumentModel } from '../../../documents/model';

describe('words in Han, Kana or Hangul get an East Asian face', () => {
  it('leaves text with no such letters as one run', () => {
    expect(eastAsianRuns('Beds: 7200', 'Arial')).toBeUndefined();
  });

  it('splits a line into runs: Latin keeps its face, Han and Kana take Yu Gothic, Hangul takes Malgun Gothic', () => {
    const runs = eastAsianRuns('Tank 水槽 and 키친', 'Arial');
    expect(runs).toEqual([
      { text: 'Tank ', options: { fontFace: 'Arial' } },
      { text: '水槽', options: { fontFace: 'Yu Gothic' } },
      { text: ' and ', options: { fontFace: 'Arial' } },
      { text: '키친', options: { fontFace: 'Malgun Gothic' } },
    ]);
  });

  it('breaks each line after its last run, so line breaks are kept', () => {
    const runs = eastAsianRuns('水槽\nBeds', 'Arial')!;
    expect(runs[0]).toEqual({ text: '水槽', options: { fontFace: 'Yu Gothic', breakLine: true } });
    expect(runs.at(-1)).toEqual({ text: 'Beds', options: { fontFace: 'Arial' } });
  });
});

describe('the drawn file carries the East Asian face on the words that need it', () => {
  it('writes the Japanese run with a:ea Yu Gothic and leaves the Latin run in the design face', async () => {
    const unzipper = (await import('unzipper')).default;
    const { codesignSlides } = await import('../../../documents/codesignSlides');
    const deck: DocumentModel = { kind: 'deck', title: 'Tank (invented)', theme: 'plain', pages: [
      { title: 'Tank (invented)', blocks: [{ type: 'text' as const, text: 'Invented cover' }] },
      { title: 'Water', blocks: [{ type: 'text' as const, text: 'Tank: 2400' }, { type: 'text' as const, text: '水槽 と ベッド' }] },
    ] };
    const r = await codesignSlides(deck, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const zip = await unzipper.Open.buffer(r.bytes);
    const xml = (await Promise.all(zip.files.filter((f) => /^ppt\/slides\/slide2\.xml$/.test(f.path)).map(async (f) => (await f.buffer()).toString('utf8')))).join('\n');
    const run = /<a:r>(?:(?!<\/a:r>)[\s\S])*?水槽(?:(?!<\/a:r>)[\s\S])*?<\/a:r>/.exec(xml)?.[0] ?? '';
    expect(run).toMatch(/<a:ea typeface="Yu Gothic"/);
    const latin = /<a:r>(?:(?!<\/a:r>)[\s\S])*?Tank: 2400(?:(?!<\/a:r>)[\s\S])*?<\/a:r>/.exec(xml)?.[0] ?? '';
    expect(latin).toMatch(/<a:latin typeface="Arial"/);
    expect(latin).not.toMatch(/Yu Gothic/);
  }, 240_000);
});
