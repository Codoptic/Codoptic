import { describe, expect, it } from 'vitest';
import { checkCitations } from '../citations';

const sources = [
  { id: 1, url: 'https://a.test', status: 'read' },
  { id: 2, url: 'https://b.test', status: 'read', read_error: null },
  { id: 3, url: 'https://c.test', status: 'read_failed', read_error: 'fetch_blocked' },
];

describe('checkCitations', () => {
  it('reports nothing when every marker matches a source and every source loaded', () => {
    expect(checkCitations('Use A [1] and B [2].', sources.slice(0, 2))).toEqual([]);
  });

  it('lists markers with no matching source, once each', () => {
    expect(checkCitations('A [1], B [7], C [7] and D [9].', sources.slice(0, 2))).toEqual(['Citations with no matching source: [7], [9]']);
  });

  it('lists sources that failed to load, with the reason', () => {
    expect(checkCitations('Only [1].', sources)).toEqual(['Source failed to load: [3] https://c.test: fetch_blocked']);
  });

  it('ignores bracketed text that is not a number', () => {
    expect(checkCitations('See [docs] and [x].', sources.slice(0, 2))).toEqual([]);
  });
});
