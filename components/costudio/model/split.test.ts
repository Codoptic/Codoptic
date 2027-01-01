import { describe, expect, it } from 'vitest';
import type { Plan } from '@/lib/costudio/timeline';
import type { Shot } from '@/lib/costudio/types';
import { momentAtPlayhead, splitAtPlayhead } from './split';

const shot = (id: string): Shot => ({ id, name: id, scene: 'main', picture: 'p', action: '', references: [], line: '', title: null, seconds: 4, move: 'hold', cut: 'cut', takes: [], still: null, clip: null });
const shots = [shot('s1'), shot('s2')];
const plan: Plan = { total: 10, placed: [
  { shot: 's1', start: 0, seconds: 4, overlap: 0, words: [] },
  { shot: 's2', start: 4, seconds: 6, overlap: 0, words: [] },
] };

describe('split at the playhead', () => {
  it('cuts the shot under the playhead at the playhead time inside it', () => {
    expect(splitAtPlayhead(shots, plan, 2.5)).toEqual({ ok: true, shotId: 's1', at: 2.5 });
    expect(splitAtPlayhead(shots, plan, 7)).toEqual({ ok: true, shotId: 's2', at: 3 });
  });
  it('says why there is no split when the playhead is too near either end', () => {
    const near = splitAtPlayhead(shots, plan, 0.4);
    expect(near.ok).toBe(false);
    if (!near.ok) expect(near.reason).toContain('at least 1 s into the shot');
    const end = splitAtPlayhead(shots, plan, 3.5);
    expect(end.ok).toBe(false);
    if (!end.ok) expect(end.reason).toContain('before the end of the shot');
  });
  it('says so when the playhead is past the film or there are no shots', () => {
    const past = splitAtPlayhead(shots, plan, 12);
    expect(past.ok).toBe(false);
    if (!past.ok) expect(past.reason).toContain('onto a shot');
    const none = splitAtPlayhead([], { total: 0, placed: [] }, 0);
    expect(none.ok).toBe(false);
  });
});

describe('use this moment as the start picture', () => {
  it('takes the shot under the playhead and the time inside it', () => {
    expect(momentAtPlayhead(shots, plan, 2.5)).toEqual({ ok: true, shotId: 's1', at: 2.5 });
    expect(momentAtPlayhead(shots, plan, 7)).toEqual({ ok: true, shotId: 's2', at: 3 });
  });
  it('says so when the playhead is past the film', () => {
    expect(momentAtPlayhead(shots, plan, 11).ok).toBe(false);
  });
});
