import { describe, expect, it } from 'vitest';
import { detectKind, lengthFrom, planShape } from '../shape';

describe('lengthFrom', () => {
  it('reads the wanted length from the request, else 30 seconds', () => {
    expect(lengthFrom('a 45 second film about the bakery')).toBe(45);
    expect(lengthFrom('make it one minute')).toBe(60);
    expect(lengthFrom('a 2 min explainer')).toBe(120);
    expect(lengthFrom('a bakery film')).toBe(30);
    expect(lengthFrom('a 9000 second film')).toBe(600);
  });
});

describe('detectKind', () => {
  it('picks the kind of film from the words of the request, else an explainer', () => {
    expect(detectKind('a 30 second ad for our new coffee')).toBe('advert');
    expect(detectKind('a short for our open day event on Saturday')).toBe('event');
    expect(detectKind('a reel for instagram about the bakery')).toBe('social');
    expect(detectKind('how our scheduler works')).toBe('explainer');
    expect(detectKind('a story about my grandmother')).toBe('story');
    expect(detectKind('a bakery film')).toBe('explainer');
  });
});

describe('planShape', () => {
  it('makes one shot per five seconds, ends on a call to act, and fills the length', () => {
    const s = planShape({ request: 'a 30 second advert for the bakery' });
    expect(s.kind).toBe('advert');
    expect(s.shots).toHaveLength(6);
    expect(s.shots[0]!.role).toBe('hook');
    expect(s.shots.at(-1)!.role).toBe('call');
    expect(s.shots.reduce((sum, x) => sum + x.seconds, 0)).toBeCloseTo(30, 0);
  });

  it('never repeats a camera move straight after itself, and gives a title only to the first and the last shot', () => {
    const s = planShape({ request: 'a 60 second story about the bakery' });
    for (let i = 1; i < s.shots.length; i++) expect(s.shots[i]!.move).not.toBe(s.shots[i - 1]!.move);
    const titled = s.shots.filter((x) => x.titleAllowed).map((x) => x.role);
    expect(titled).toEqual(['opening', 'ending']);
  });

  it('gives each shot words for what it is for, so the model knows its job', () => {
    const s = planShape({ request: 'a bakery film', kind: 'product' });
    expect(s.shots.map((x) => x.role)[0]).toBe('hook');
    expect(s.slots[0]!.help).toMatch(/stops the viewer/);
  });
});
