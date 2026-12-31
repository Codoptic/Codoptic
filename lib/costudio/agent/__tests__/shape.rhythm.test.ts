import { describe, expect, it } from 'vitest';
import { planShape, type Kind, KINDS } from '../shape';

describe('the shapes of each kind', () => {
  it('gives a story its beats in order, with the tries growing for a longer film', () => {
    expect(planShape({ request: 'a 30 second story about a fox', kind: 'story' }).shots.map((s) => s.role)).toEqual(['opening', 'want', 'trouble', 'try', 'turn', 'ending']);
    const long = planShape({ request: 'a 60 second story about a fox', kind: 'story' }).shots.map((s) => s.role);
    expect(long.filter((r) => r === 'try').length).toBeGreaterThan(1);
    expect(long[0]).toBe('opening');
    expect(long.at(-1)).toBe('ending');
  });

  it('gives an explainer its steps in order, between a hook and a resting end', () => {
    const roles = planShape({ request: 'explain how the scheduler works', kind: 'explainer' }).shots.map((s) => s.role);
    expect(roles[0]).toBe('hook');
    expect(roles.at(-1)).toBe('ending');
    expect(roles.slice(1, -1).every((r) => r === 'step')).toBe(true);
  });

  it('gives a tribute warm memories and a closing, and a trailer teasers and a turn', () => {
    const tribute = planShape({ request: 'a tribute to my dad', kind: 'tribute', seconds: 30 }).shots.map((s) => s.role);
    expect(tribute[0]).toBe('opening');
    expect(tribute.at(-1)).toBe('ending');
    expect(tribute.slice(1, -1).every((r) => r === 'memory')).toBe(true);
    const trailer = planShape({ request: 'a trailer', kind: 'trailer', seconds: 30 }).shots.map((s) => s.role);
    expect(trailer).toContain('tease');
    expect(trailer).toContain('turn');
  });

  it('gives every kind a plain one-sentence help line for each slot', () => {
    for (const kind of KINDS) {
      for (const s of planShape({ request: 'a film', kind, seconds: 40 }).slots) {
        expect(s.help).toMatch(/\.$/);
        expect(s.help.split(/(?<=\.)\s/).length).toBeLessThanOrEqual(2);
      }
    }
  });
});

describe('rhythm', () => {
  const lengths = [2, 7, 15, 30, 45, 60, 90, 120];
  it('adds up to the asked length exactly, for every kind and length', () => {
    for (const kind of KINDS as readonly Kind[]) {
      for (const seconds of lengths) {
        const s = planShape({ request: 'a film', kind, seconds });
        expect(s.shots.reduce((sum, x) => sum + x.seconds, 0)).toBe(seconds);
        for (const x of s.shots) expect(Number.isInteger(x.seconds) && x.seconds >= 1).toBe(true);
      }
    }
  });

  it('makes the opening short, the turn longer, the details quick and the ending held', () => {
    const story = planShape({ request: 'a 45 second story', kind: 'story' }).shots;
    const by = (role: string) => story.find((x) => x.role === role)!.seconds;
    expect(by('opening')).toBeLessThan(by('turn'));
    expect(by('turn')).toBeGreaterThan(by('try'));
    expect(by('ending')).toBeGreaterThanOrEqual(by('turn'));
    const event = planShape({ request: 'an event', kind: 'event', seconds: 45 }).shots;
    expect(event.find((x) => x.role === 'detail')!.seconds).toBeLessThan(event.find((x) => x.role === 'call')!.seconds + 1);
  });

  it('never repeats a camera move straight after itself, and holds on the ending', () => {
    for (const kind of KINDS as readonly Kind[]) {
      for (const seconds of lengths) {
        const shots = planShape({ request: 'a film', kind, seconds }).shots;
        for (let i = 1; i < shots.length; i++) expect(shots[i]!.move).not.toBe(shots[i - 1]!.move);
        expect(shots.at(-1)!.move).toBe('hold');
      }
    }
  });

  it('uses push-in for feeling, pan for places and things, and at least three moves in a film', () => {
    const story = planShape({ request: 'a 60 second story', kind: 'story' }).shots;
    expect(story[0]!.move).toBe('pan_right');
    expect(new Set(story.map((x) => x.move)).size).toBeGreaterThanOrEqual(3);
    expect(planShape({ request: 'a 30 second tribute', kind: 'tribute' }).shots[1]!.move).toMatch(/push_in|hold/);
  });
});
