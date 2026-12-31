import { describe, expect, it } from 'vitest';
import { checkFilm } from '../checks';
import { planShape } from '../shape';
import { RECORDED } from './recorded';

/** The two real plans a free model wrote, through the checks as they are now. Before this change both passed with no problems. */
function problemsOf(name: string) {
  const r = RECORDED.find((x) => x.name === name)!;
  const shape = planShape({ request: r.idea });
  const slots = shape.shots.map((s) => ({ index: s.index, role: s.role, seconds: s.seconds, titleAllowed: s.titleAllowed, help: s.help }));
  const draft = {
    kind: shape.kind,
    purpose: r.purpose,
    audience: r.audience,
    title: r.title,
    // The shot lengths and moves are the shape's, as plan_film uses them, not the lengths the model wrote.
    shots: r.shots.map((s, i) => ({ name: s.name, picture: s.picture, line: s.line, title: s.title ? { text: s.title, place: 'centre' as const } : null, seconds: shape.shots[i]!.seconds, move: shape.shots[i]!.move })),
  };
  return { kind: shape.kind, problems: checkFilm(draft, { given: r.idea, rate: 170, slots }).problems };
}

describe('replay of the recorded advert (plan-1)', () => {
  const { kind, problems } = problemsOf('plan-1');
  it('is read as an advert', () => expect(kind).toBe('advert'));
  it('refuses the invented claim "hot stone oven" in the picture', () => expect(problems).toContain('Shot 3: "hot stone oven" in the picture is a claim the person did not give. Take it out, or ask for it.'));
  it('refuses the sign in the picture of the call', () => expect(problems.some((p) => p.startsWith('Shot 6: the picture asks for writing or a sign.'))).toBe(true));
  it('refuses the lines that repeat "baked fresh every morning"', () => {
    for (const n of [2, 3, 4, 5]) expect(problems.some((p) => p.startsWith(`Shot ${n} says what shot 1 already says`) || p.startsWith(`Shot ${n} says what shot`))).toBe(true);
  });
});

describe('replay of the recorded lighthouse story (plan-2)', () => {
  const { kind, problems } = problemsOf('plan-2');
  it('is read as a story, so it makes no business claims', () => {
    expect(kind).toBe('story');
    expect(problems.some((p) => p.includes('claim'))).toBe(false);
  });
  it('refuses the 14-word opening line, which a 4-second shot cannot hold', () => {
    expect(problems).toContain('Shot 1: the line is 14 words, about 4.9 seconds at 170 words a minute, but the shot is 4 seconds. Shorten the line to 11 words or fewer.');
  });
  it('catches the American spellings the person did not use', () => {
    expect(problems.some((p) => p.includes('"gray" in the picture'))).toBe(true);
    expect(problems.some((p) => p.includes('"harbor" in the line'))).toBe(true);
  });
});
