import { describe, expect, it } from 'vitest';
import { runRecap, waitsFor } from '../runRecap';
import type { FeedItem, NeedView } from '../types';

const item = (over: Partial<FeedItem> & Pick<FeedItem, 'id' | 'kind' | 'text' | 'at'>): FeedItem => ({ ...over });

const feed: FeedItem[] = [
  item({ id: '1', kind: 'file', text: 'src/old.ts', at: 100 }),
  item({ id: '2', kind: 'check', text: 'npm test', tone: 'bad', at: 200 }),
  item({ id: '3', kind: 'file', text: 'docs/report.md', at: 300 }),
  item({ id: '4', kind: 'file', text: 'docs/report.md', at: 310 }),
  item({ id: '5', kind: 'check', text: 'npm test', tone: 'good', at: 400 }),
  item({ id: '6', kind: 'agent', text: 'Done.', at: 410 }),
];

describe('the recap of a run the phone was away from', () => {
  it('counts only what came after the last look, each file once', () => {
    expect(runRecap(feed, 250)).toEqual({ files: ['docs/report.md'], check: { text: 'npm test', tone: 'good' } });
  });

  it('gives the last check and its result, not the first', () => {
    expect(runRecap(feed, 0)?.check).toEqual({ text: 'npm test', tone: 'good' });
  });

  it('is the same for the same feed', () => {
    expect(runRecap(feed, 150, 'your answer')).toEqual(runRecap(feed, 150, 'your answer'));
  });

  it('says nothing when nothing newer than the last look needs saying', () => {
    expect(runRecap(feed, 410)).toBeNull();
    expect(runRecap([item({ id: '7', kind: 'agent', text: 'Thinking.', at: 500 })], 0)).toBeNull();
  });

  it('keeps what the run waits for even with no new files or checks', () => {
    expect(runRecap([], 0, 'your approval')).toEqual({ files: [], waits: 'your approval' });
  });

  it('names the first need that is waiting', () => {
    const need = (kind: NeedView['kind']) => ({ kind }) as NeedView;
    expect(waitsFor([need('question'), need('approval')])).toBe('your answer');
    expect(waitsFor([need('review')])).toBe('you to keep or undo its changes');
    expect(waitsFor([])).toBeUndefined();
  });
});
