import { describe, expect, it } from 'vitest';
import { planFor, estimateSpokenFor, lineNeedFor } from './plan';
import { trimChange } from '../model/trim';
import type { Project, Shot } from '@/lib/costudio/types';

const shot = (id: string, extra: Partial<Shot> = {}): Shot => ({
  id, name: id, scene: 'main', picture: 'door', action: '', references: [], line: '', title: null, seconds: 4, move: 'hold', cut: 'cut', takes: [], still: null, clip: null, ...extra,
});
const project = (shots: Shot[], rate = 170): Project =>
  ({ id: 'abcdef0123456789', idea: '', title: 'T', purpose: '', audience: '', formats: ['16:9'], look: '', brand: { ink: '#000', paper: '#fff', accent: '#0f0', font: 'Inter' }, references: [], shots, voice: { on: true, engine: 'mac', name: '', rate }, music: { asset: null, title: '', level: 0.3 }, captions: { on: false, style: 'plain' }, budgetCents: 0, rev: 1, createdAt: 1, updatedAt: 1 }) as Project;

describe('the screen plan', () => {
  it('uses the same rule as the film: a shot is as long as asked, or its line plus a breath', () => {
    const p = project([shot('a', { seconds: 2, line: 'Every morning the same route to the bakery on Main Street.' }), shot('b', { seconds: 5 })]);
    const plan = planFor(p, {});
    expect(plan.placed[0]?.seconds).toBeGreaterThan(2);
    expect(plan.placed[1]?.start).toBe(plan.placed[0]?.seconds);
    expect(plan.total).toBe(plan.placed[1]!.start + 5);
  });

  it('uses the real spoken length once a line has been spoken', () => {
    const p = project([shot('a', { seconds: 2, line: 'Hello there.' })]);
    const estimated = planFor(p, {});
    const real = planFor(p, { a: { seconds: 6, words: [{ text: 'Hello', start: 0, end: 3 }, { text: 'there.', start: 3, end: 6 }] } });
    expect(estimated.placed[0]?.seconds).toBeLessThan(real.placed[0]!.seconds);
    expect(real.placed[0]?.seconds).toBe(6.4);
  });

  it('estimates the words of a line that is not yet spoken, spread evenly', () => {
    const e = estimateSpokenFor(project([shot('a', { line: 'One two three' })]));
    expect(e.a?.words.map((w) => w.text)).toEqual(['One', 'two', 'three']);
    expect(e.a?.words[2]?.end).toBeCloseTo(e.a!.seconds, 5);
  });
});

describe('a spoken line that is still the shot\'s line', () => {
  it('is not used for a line that has been changed since it was spoken', () => {
    const p = project([shot('a', { seconds: 2, line: 'Hello there now.' })]);
    const oldWords = { a: { seconds: 6, words: [{ text: 'Hello', start: 0, end: 3 }, { text: 'there.', start: 3, end: 6 }] } };
    const plan = planFor(p, oldWords);
    // The old line's length is not shown: the new line's estimate is, until its voice is made again.
    expect(plan.placed[0]?.seconds).toBeLessThan(6);
    expect(plan.placed[0]?.words.map((w) => w.text)).toEqual(['Hello', 'there', 'now.']);
  });

  it('is used for the line it was made from, with the same words spaced as the line has them', () => {
    const p = project([shot('a', { seconds: 2, line: '  Hello   there.  ' })]);
    const plan = planFor(p, { a: { seconds: 6, words: [{ text: 'Hello', start: 0, end: 3 }, { text: 'there.', start: 3, end: 6 }] } });
    expect(plan.placed[0]?.seconds).toBe(6.4);
  });
});

describe('the trim handle once the voice has made a line', () => {
  const words = [{ text: 'Hello', start: 0, end: 3 }, { text: 'there.', start: 3, end: 6 }];

  it('stops at the spoken length and says "The voice needs", not "about", after the voice made the line', () => {
    const p = project([shot('a', { seconds: 2, line: 'Hello there.' })]);
    const need = lineNeedFor(p, { a: { seconds: 6, words } }, p.shots[0]!);
    expect(need).toEqual({ seconds: 6.4, spoken: true });
    const { change, note } = trimChange(p.shots[0]!, 'end', -10, need);
    expect(change).toEqual({ from: 0, seconds: 6.4 });
    expect(note).toBe('The voice needs 6.4 s');
  });

  it('goes back to the estimate when the line was changed after it was made', () => {
    const p = project([shot('a', { seconds: 2, line: 'Something new.' })]);
    const need = lineNeedFor(p, { a: { seconds: 6, words } }, p.shots[0]!);
    expect(need?.spoken).toBe(false);
    const { note } = trimChange(p.shots[0]!, 'end', -10, need);
    expect(note).toMatch(/^The voice will need about \d+ s$/);
  });
});
