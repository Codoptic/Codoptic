import { describe, expect, it } from 'vitest';
import { mergeRuns, normaliseUrl } from '../merge';
import { sourceTier, TIER_WORDS } from '../sourceTier';

const hit = (url: string, title = url) => ({ index: 0, title, url, published_date: null, highlights: null, text: null });

describe('normaliseUrl', () => {
  it('ignores tracking parameters, www, trailing slash, fragment and scheme', () => {
    expect(normaliseUrl('https://www.Example.com/docs/?utm_source=x&b=2&a=1#top')).toBe(normaliseUrl('http://example.com/docs?a=1&b=2'));
  });

  it('keeps a real path and a real parameter', () => {
    expect(normaliseUrl('https://a.test/x?page=2')).not.toBe(normaliseUrl('https://a.test/x?page=3'));
    expect(normaliseUrl('https://a.test/x')).not.toBe(normaliseUrl('https://a.test/y'));
  });

  it('returns null for an address that does not parse', () => {
    expect(normaliseUrl('not a url')).toBeNull();
  });
});

describe('mergeRuns', () => {
  it('joins duplicate addresses and says which sources found each', () => {
    const out = mergeRuns(
      [
        { label: 'Exa', hits: [hit('https://a.test/one'), hit('https://b.test/two')] },
        { label: 'FreeRouter', hits: [hit('https://www.b.test/two/?utm_medium=email')] },
      ],
      { numResults: 5 },
    );
    // Two sources place b.test/two, so it rises above a.test/one.
    expect(out.map((r) => r.url)).toEqual(['https://b.test/two', 'https://a.test/one']);
    expect(out[0]!.sources).toEqual(['Exa', 'FreeRouter']);
  });

  it('ranks a result that several sources place high above one only one source has', () => {
    const out = mergeRuns(
      [
        { label: 'A', hits: [hit('https://only-a.test'), hit('https://both.test')] },
        { label: 'B', hits: [hit('https://both.test'), hit('https://only-b.test')] },
      ],
      { numResults: 5 },
    );
    expect(out[0]!.url).toBe('https://both.test');
  });

  it('keeps no more than two results from one site in the first ten, unless sites were asked for', () => {
    const many = Array.from({ length: 6 }, (_, i) => hit(`https://one.test/${i}`));
    // Ten other sites, so the cap can be kept. With too few other sites the overflow follows in rank order.
    const others = Array.from({ length: 10 }, (_, i) => hit(`https://other${i}.test/`));
    const capped = mergeRuns([{ label: 'A', hits: [...many, ...others] }], { numResults: 10 });
    const firstTen = capped.slice(0, 10).map((r) => new URL(r.url).hostname);
    expect(firstTen.filter((h) => h === 'one.test')).toHaveLength(2);
    const open = mergeRuns([{ label: 'A', hits: [...many, ...others] }], { numResults: 10, includeDomains: ['one.test'] });
    expect(open.slice(0, 6).every((r) => r.url.startsWith('https://one.test/'))).toBe(true);
  });

  it('breaks an exact tie by source tier, then by the order sources were asked', () => {
    const out = mergeRuns([{ label: 'A', hits: [hit('https://blog.test/x'), hit('https://agency.gov.au/x')] }], { numResults: 2 });
    expect(out[0]!.url).toBe('https://blog.test/x'); // same rank, different sources: the first seen keeps its place
    const tied = mergeRuns(
      [
        { label: 'A', hits: [hit('https://blog.test/x')] },
        { label: 'B', hits: [hit('https://agency.gov.au/x')] },
      ],
      { numResults: 2 },
    );
    expect(tied[0]!.url).toBe('https://agency.gov.au/x');
    expect(tied[0]!.tier_label).toBe(TIER_WORDS.official);
  });
});

describe('sourceTier', () => {
  it('reads government, education, docs and registries from the address', () => {
    expect(sourceTier('https://www.ato.gov.au/x')).toBe('official');
    expect(sourceTier('https://www.unsw.edu.au/x')).toBe('reference');
    expect(sourceTier('https://docs.example.dev/start')).toBe('press_docs');
    expect(sourceTier('https://www.npmjs.com/package/x')).toBe('reference');
  });

  it('marks a short list of aggregators as low, and everything else as other', () => {
    expect(sourceTier('https://www.pinterest.com/pin/1')).toBe('low');
    expect(sourceTier('https://example.com/')).toBe('other');
    expect(sourceTier('nonsense')).toBe('other');
  });
});
