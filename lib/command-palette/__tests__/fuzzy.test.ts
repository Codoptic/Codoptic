import { describe, expect, it } from 'vitest';
import { fuzzyScore, matchScore, rankItems } from '../fuzzy';

describe('fuzzyScore', () => {
  it('matches letters in order and rejects letters that are out of order or missing', () => {
    expect(fuzzyScore('nco', 'New Conversation')).not.toBeNull();
    expect(fuzzyScore('ocn', 'New Conversation')).toBeNull();
    expect(fuzzyScore('zz', 'New Conversation')).toBeNull();
  });

  it('ranks a contiguous match and a word-start match above letters spread across the text', () => {
    const contiguous = fuzzyScore('conv', 'New conversation') ?? 0;
    const spread = fuzzyScore('conv', 'c-o-n-v-ersation') ?? 0;
    expect(contiguous).toBeGreaterThan(spread);
    expect(fuzzyScore('conv', 'start conversation')).toBeGreaterThan(fuzzyScore('conv', 'xxxxxxxxconversation') ?? 0);
  });

  it('is case-insensitive and an empty word matches anything', () => {
    expect(fuzzyScore('NEW', 'new conversation')).not.toBeNull();
    expect(fuzzyScore('', 'anything')).toBe(0);
  });
});

describe('matchScore', () => {
  it('needs every typed word to match the title or the keywords', () => {
    const item = { title: 'Switch to conversation: Login fix', keywords: ['session', 'chat'] };
    expect(matchScore('login chat', item)).not.toBeNull();
    expect(matchScore('login billing', item)).toBeNull();
  });

  it('counts a keyword match for less than a title match', () => {
    const onTitle = matchScore('stop', { title: 'Stop the run', keywords: [] }) ?? 0;
    const onKeyword = matchScore('stop', { title: 'Cancel the work', keywords: ['stop'] }) ?? 0;
    expect(onTitle).toBeGreaterThan(onKeyword);
  });
});

describe('rankItems', () => {
  const items = [
    { id: 'a', title: 'Open settings' },
    { id: 'b', title: 'New conversation' },
    { id: 'c', title: 'Stop the run' },
  ];

  it('lists recently used actions first when nothing is typed, keeping the rest in their order', () => {
    expect(rankItems(items, '', ['c', 'a']).map((item) => item.id)).toEqual(['c', 'a', 'b']);
    expect(rankItems(items, '  ', []).map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('filters by the query and puts the best match first, with recency only breaking ties', () => {
    expect(rankItems(items, 'stop', ['a']).map((item) => item.id)).toEqual(['c']);
    expect(rankItems(items, 'conv', []).map((item) => item.id)).toEqual(['b']);
  });

  it('returns nothing when no action matches', () => {
    expect(rankItems(items, 'billing', [])).toEqual([]);
  });
});
