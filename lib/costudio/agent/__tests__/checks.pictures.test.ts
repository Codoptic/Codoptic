import { describe, expect, it } from 'vitest';
import { checkFilm, type Draft } from '../checks';
import { pictureRequest } from '../../prompt';
import { project } from '../../__tests__/fixtures';

const slots = [1, 2, 3].map((index) => ({ index, role: 'detail', seconds: 5, titleAllowed: index === 1, help: '' }));
const draft = (picture: string): Draft => ({
  kind: 'advert',
  purpose: 'Get people in the door',
  audience: 'Local families',
  title: '',
  shots: [
    { name: 'Door', picture, line: 'Fresh bread.', title: null, seconds: 5, move: 'push_in' },
    { name: 'Oven', picture: 'loaves cooling on a rack', line: '', title: null, seconds: 5, move: 'pan_right' },
    { name: 'Counter', picture: 'a child choosing a bun', line: '', title: null, seconds: 5, move: 'hold' },
  ],
});

describe('checkFilm: pictures with words', () => {
  it('flags a picture that asks for a sign, and says to take the words out', () => {
    const r = checkFilm(draft('A welcoming bakery storefront sign on Hill Street'), { given: 'Fresh bread on Hill Street.', rate: 170, slots });
    expect(r.problems).toEqual(['Shot 1: the picture asks for writing or a sign. Take the words out: "A welcoming bakery storefront on Hill Street".']);
  });

  it('flags a picture about its words that cannot be rewritten', () => {
    const r = checkFilm(draft('A menu board listing the bread prices'), { given: 'Fresh bread on Hill Street.', rate: 170, slots });
    expect(r.problems.some((p) => p.startsWith('Shot 1:') && p.includes('menu'))).toBe(true);
  });

  it('a clean picture passes', () => {
    const r = checkFilm(draft('Golden loaves on a wooden counter'), { given: 'Fresh bread on Hill Street.', rate: 170, slots });
    expect(r.problems).toEqual([]);
  });
});

describe('the picture request says no text, no letters, no signs, once', () => {
  it('adds the rule to every picture, and still ends with the older no-words rule', () => {
    const shot = { id: 's1', name: 'Door', scene: 'main', picture: 'the door', action: '', references: [], line: '', title: null, seconds: 4, move: 'hold' as const, cut: 'cut' as const, takes: [], still: null, clip: null };
    const text = pictureRequest(project(), shot, '16:9').prompt;
    expect(text).toContain('No text, no letters, no signs.');
    expect(text.split('No text, no letters, no signs.').length).toBe(2);
  });
});
