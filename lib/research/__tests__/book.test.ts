import { describe, expect, it } from 'vitest';
import { SourceBook } from '../book';

describe('SourceBook.register', () => {
  it('does not turn a javascript: or data: search hit into a source', () => {
    const book = new SourceBook([]);
    expect(book.register({ url: 'javascript:void(0)', title: 'Bad', date: null, snippet: '' }, 'L1')).toBeNull();
    expect(book.register({ url: 'data:text/html,hi', title: 'Bad', date: null, snippet: '' }, 'L1')).toBeNull();
    expect(book.sources).toHaveLength(0);
  });

  it('keeps an https hit as a web source', () => {
    const book = new SourceBook([]);
    const source = book.register({ url: 'https://a.test/x#top', title: 'A', date: null, snippet: '' }, 'L1');
    expect(source?.kind).toBe('web');
    expect(source?.address).toBe('https://a.test/x');
  });
});
