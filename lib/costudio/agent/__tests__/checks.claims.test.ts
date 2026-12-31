import { describe, expect, it } from 'vitest';
import { checkFilm, type Draft } from '../checks';

const slots = [1, 2].map((index) => ({ index, role: 'detail', seconds: 5, titleAllowed: index === 1, help: '' }));
const draft = (kind: Draft['kind'], line: string, picture = 'loaves cooling on a rack'): Draft => ({
  kind,
  purpose: 'Sell bread',
  audience: 'Locals',
  title: '',
  shots: [
    { name: 'Loaves', picture, line, title: null, seconds: 5, move: 'push_in' },
    { name: 'Counter', picture: 'a child choosing a bun', line: '', title: null, seconds: 5, move: 'pan_right' },
  ],
});
const given = 'A bakery on Hill Street. We bake bread every morning.';

describe('checkFilm: business claims the person did not give', () => {
  it('flags proven, award-winning and a hot stone oven in an advert, a product film or an event', () => {
    for (const kind of ['advert', 'product', 'event'] as const) {
      const r = checkFilm(draft(kind, 'Proven recipes, award-winning bread, baked in a hot stone oven.'), { given, rate: 170, slots });
      expect(r.problems.some((p) => p.includes('"proven"') && p.includes("not in the person's words") === false)).toBe(true);
      expect(r.problems.some((p) => p.includes('"award-winning"'))).toBe(true);
      expect(r.problems.some((p) => p.includes('"hot stone oven"'))).toBe(true);
    }
  });

  it('flags a claim that is only in the picture, not the line', () => {
    const r = checkFilm(draft('advert', 'Fresh bread.', 'a baker placing bread into a hot stone oven'), { given, rate: 170, slots });
    expect(r.problems.some((p) => p.startsWith('Shot 1:') && p.includes('"hot stone oven"'))).toBe(true);
  });

  it('lets a story say what it likes: an invented oven in a children\'s story is fine', () => {
    const r = checkFilm(draft('story', 'Proven by the fog, the hot stone oven glowed.'), { given, rate: 170, slots });
    expect(r.problems.filter((p) => p.includes('claim'))).toEqual([]);
  });

  it('lets a claim through when the person gave it', () => {
    const r = checkFilm(draft('advert', 'Our hot stone oven makes bread.'), { given: `${given} We use a hot stone oven.`, rate: 170, slots });
    expect(r.problems.filter((p) => p.includes('"hot stone oven"'))).toEqual([]);
  });
});
