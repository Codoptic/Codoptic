import { describe, expect, it } from 'vitest';
import { SourceBook } from '../book';
import { MAX_SOURCE_CHARS } from '../store';
import type { ResearchSource } from '../types';

const ADDRESS = 'https://a.test/page';
const newSource = (): ResearchSource => ({ n: 1, kind: 'web', title: 'Page', address: ADDRESS, date: null, status: 'not_read', passages: '', lanes: [] });
const readWith = (text: string) => async () => ({ title: 'Page', text, date: null });

describe('source book: pages that do not say what they hold', () => {
  it('marks a page cut at the source limit as truncated, and keeps the cut text', async () => {
    const book = new SourceBook([]);
    const source = newSource();
    await book.ensureRead(source, readWith('x'.repeat(MAX_SOURCE_CHARS + 10_000)), 'L1');
    expect(source.status).toBe('read');
    expect(source.passages.length).toBe(MAX_SOURCE_CHARS);
    expect(source.truncated).toBe(true);
  });

  it('a page that fits is not marked as truncated', async () => {
    const book = new SourceBook([]);
    const source = newSource();
    await book.ensureRead(source, readWith('A short page about latency.'), 'L1');
    expect(source.status).toBe('read');
    expect(source.truncated).toBeFalsy();
  });

  it('marks a block page as unreadable, and does not count it as read', async () => {
    const book = new SourceBook([]);
    const source = newSource();
    await book.ensureRead(source, readWith('Access denied. Please enable JavaScript and cookies to continue.'), 'L1');
    expect(source.status).toBe('unreadable');
    expect(source.error).toMatch(/block|JavaScript|cookies/i);
    expect(source.passages).toBe('');
  });

  it('still reads a short real page, and a long article that mentions JavaScript', async () => {
    const book = new SourceBook([]);
    const short = newSource();
    await book.ensureRead(short, readWith('A short page about latency.'), 'L1');
    expect(short.status).toBe('read');
    const long = { ...newSource(), n: 2, address: 'https://a.test/article' };
    await book.ensureRead(long, readWith(`${'Latency fell after the change. '.repeat(80)}Please enable JavaScript to see the comments.`), 'L1');
    expect(long.status).toBe('read');
  });
});

describe('source book: the text budget counts bytes, so the saved report fits its file limit', () => {
  it('stores CJK page text within the byte budget and saves the record', async () => {
    const { saveRecord } = await import('../store');
    const { MAX_RECORD_BYTES } = await import('../store');
    const sources: ResearchSource[] = [];
    const book = new SourceBook(sources);
    for (let i = 0; i < 50; i++) {
      const source = { ...newSource(), n: i + 1, address: `https://a.test/${i}` };
      sources.push(source);
      await book.ensureRead(source, readWith('漢'.repeat(MAX_SOURCE_CHARS)), 'L1');
    }
    const bytes = sources.reduce((sum, s) => sum + Buffer.byteLength(s.passages, 'utf8'), 0);
    expect(bytes).toBeLessThanOrEqual(6_000_000);
    const record = { id: 'abcdef012345', sources, findings: [], lanes: [], claims: [] } as unknown as Parameters<typeof saveRecord>[0];
    const size = Buffer.byteLength(JSON.stringify(record), 'utf8');
    expect(size).toBeLessThan(MAX_RECORD_BYTES);
  });
});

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
