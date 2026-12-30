import { describe, expect, it } from 'vitest';
import { estimateSpoken, place, type Spoken } from '../timeline';
import type { Placed, Project, Shot } from '../types';

function shot(id: string, patch: Partial<Shot> = {}): Shot {
  return {
    id, name: id, scene: 's1', picture: '', action: '', references: [], line: '', title: null,
    seconds: 4, move: 'hold', cut: 'cut', takes: [], still: null, clip: null, ...patch,
  };
}
function project(shots: Shot[]): Project {
  return {
    id: 'p', title: 'T', idea: '', purpose: '', audience: '', formats: ['16:9'], look: '',
    brand: { ink: '#111111', paper: '#ffffff', accent: '#0a7', font: 'Inter' }, references: [], shots,
    voice: { on: true, engine: 'mac', name: 'Lee', rate: 170 }, music: { asset: null, title: '', level: 0.3 },
    captions: { on: true, style: 'plain' }, budgetCents: 0, rev: 1, createdAt: 0, updatedAt: 0,
  };
}

describe('place', () => {
  it('uses the asked length when there is no spoken line', () => {
    const r = place(project([shot('a', { seconds: 5 }), shot('b', { seconds: 3 })]), {});
    expect(r.placed.map((p) => [p.shot, p.start, p.seconds])).toEqual([['a', 0, 5], ['b', 5, 3]]);
    expect(r.total).toBe(8);
  });

  it('lengthens a shot to the spoken line plus 0.4 s of breath when that is longer', () => {
    const spoken: Spoken = { a: { seconds: 6.1, words: [{ text: 'Hello', start: 0, end: 0.5 }] } };
    const r = place(project([shot('a', { seconds: 4, line: 'Hello' })]), spoken);
    expect(r.placed[0]?.seconds).toBeCloseTo(6.5, 6);
    expect(r.total).toBeCloseTo(6.5, 6);
  });

  it('keeps the asked length when the spoken line is short', () => {
    const spoken: Spoken = { a: { seconds: 1, words: [] } };
    const r = place(project([shot('a', { seconds: 4, line: 'Hi' })]), spoken);
    expect(r.placed[0]?.seconds).toBe(4);
  });

  it('overlaps a crossfade with the shot before and shortens the film by the overlap', () => {
    const r = place(project([shot('a', { seconds: 4 }), shot('b', { seconds: 4, cut: 'crossfade' })]), {});
    const b = r.placed[1] as Placed;
    expect(b.overlap).toBeCloseTo(0.5, 6);
    expect(b.start).toBeCloseTo(3.5, 6);
    expect(r.total).toBeCloseTo(7.5, 6);
  });

  it('makes a cut overlap nothing, so the next shot starts exactly where the last ends', () => {
    const r = place(project([shot('a', { seconds: 5 }), shot('b')]), {});
    expect(r.placed[1]?.overlap).toBe(0);
    expect(r.placed[1]?.start).toBe(5);
  });

  it('gives caption words absolute times inside the shot', () => {
    const spoken: Spoken = { b: { seconds: 2, words: [{ text: 'Fresh', start: 0.1, end: 0.6 }, { text: 'bread', start: 0.7, end: 1.2 }] } };
    const r = place(project([shot('a', { seconds: 3 }), shot('b', { seconds: 2, line: 'Fresh bread' })]), spoken);
    const b = r.placed[1] as Placed;
    expect(b.words).toEqual([
      { text: 'Fresh', start: b.start + 0.1, end: b.start + 0.6 },
      { text: 'bread', start: b.start + 0.7, end: b.start + 1.2 },
    ]);
  });

  it('clamps a shot to the allowed length range', () => {
    const r = place(project([shot('a', { seconds: 0.2 }), shot('b', { seconds: 99 })]), {});
    expect(r.placed[0]?.seconds).toBe(1);
    expect(r.placed[1]?.seconds).toBe(20);
  });

  it('gives an empty film a length of zero', () => {
    expect(place(project([]), {})).toEqual({ placed: [], total: 0 });
  });
});

describe('estimateSpoken', () => {
  it('estimates from words and rate, never less than one second for a line', () => {
    expect(estimateSpoken('', 170)).toBe(0);
    expect(estimateSpoken('one two three four five six seven eight nine ten', 170)).toBeGreaterThan(3);
    expect(estimateSpoken('Hi', 170)).toBeGreaterThanOrEqual(1);
  });
});
