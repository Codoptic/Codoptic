import { describe, expect, it } from 'vitest';
import { checkFilm, type Draft } from '../checks';

const slot = (index: number, titleAllowed: boolean) => ({ index, role: index === 1 ? 'hook' : 'detail', seconds: 5, titleAllowed, help: '' }) as const;
const draft = (over: Partial<Draft> = {}): Draft => ({
  kind: 'advert',
  purpose: 'Get people in the door',
  audience: 'Local families',
  title: '',
  shots: [
    { name: 'Door', picture: 'the bakery door at dawn', line: 'Fresh bread every morning.', title: null, seconds: 5, move: 'push_in' },
    { name: 'Oven', picture: 'loaves cooling on a rack', line: 'Made by hand.', title: null, seconds: 5, move: 'pan_right' },
    { name: 'Counter', picture: 'a child choosing a bun', line: '', title: null, seconds: 5, move: 'hold' },
  ],
  ...over,
});
const slots = [slot(1, true), slot(2, false), slot(3, true)];
const givenWords = 'A bakery opens on Main Street at dawn. Fresh bread every morning. Made by hand.';

describe('checkFilm', () => {
  it('passes a film whose words are the person\'s and whose shots fit', () => {
    expect(checkFilm(draft(), { given: givenWords, rate: 170, slots })).toEqual({ ok: true, problems: [], gaps: [] });
  });

  it('flags a line too long for its shot at the voice rate, and says the most words it may have', () => {
    const long = 'Fresh bread every morning, made by hand, with flour from the valley and butter from the farm down the road.';
    const r = checkFilm(draft({ shots: [{ ...draft().shots[0]!, line: long }, draft().shots[1]!, draft().shots[2]!] }), { given: `${givenWords} ${long}`, rate: 170, slots });
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/^Shot 1: the line is 20 words, about 7\.1 seconds at 170 words a minute, but the shot is 5 seconds\. Shorten the line to 14 words or fewer\.$/);
  });

  it('flags a figure, date or name the person did not give', () => {
    const r = checkFilm(draft({ shots: [{ ...draft().shots[0]!, line: 'Open since 1998 on Main Street.' }, draft().shots[1]!, draft().shots[2]!] }), { given: givenWords, rate: 170, slots });
    expect(r.problems.some((p) => p.startsWith('Shot 1:') && p.includes('1998') && p.includes("not in the person's words"))).toBe(true);
  });

  it('flags two shots with the same picture words, two moves in a row, and a title off the hook or the call', () => {
    const r = checkFilm(
      draft({
        shots: [
          { ...draft().shots[0]!, move: 'push_in' },
          { ...draft().shots[1]!, picture: 'the bakery door at dawn', move: 'push_in', title: { text: 'Bakery', place: 'centre' } },
          draft().shots[2]!,
        ],
      }),
      { given: givenWords, rate: 170, slots },
    );
    expect(r.problems).toContain('Shots 1 and 2 have the same picture words. Give each shot its own picture.');
    expect(r.problems).toContain('Shots 1 and 2 both move push_in. Change one.');
    expect(r.problems).toContain('Shot 2 has a title. Titles go only on the first and the last shot.');
  });

  it('asks the person once for what a film needs and they did not give: an event with no date', () => {
    const r = checkFilm(draft({ kind: 'event' }), { given: 'Our open day is at the bakery.', rate: 170, slots });
    expect(r.gaps).toEqual(['When is the event? Say the day and the time.']);
    expect(r.problems).toEqual([]);
  });
});
