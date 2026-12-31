import { describe, expect, it } from 'vitest';
import { runFilmTool, type FilmPort } from '../tools';
import { planShape } from '../shape';
import { apply } from '../../ops';
import { project } from '../../__tests__/fixtures';
import type { Project } from '../../types';

const STORY = "Make a 30 second film about a lighthouse keeper's cat who waits each night for the supply boat. Gentle and a little funny, told by a storyteller.";
const ADVERT = 'A 30 second advert for our bakery. Open on Hill Street.';

function port(words: string): FilmPort & { film: Project | null } {
  return {
    film: null as Project | null,
    async read() {
      return this.film;
    },
    async create(input: { idea: string; title: string; purpose: string; audience: string; formats: Project['formats'] }) {
      this.film = project({ id: 'p9', title: input.title, idea: input.idea, purpose: input.purpose, audience: input.audience, formats: input.formats, shots: [], references: [] });
      return this.film;
    },
    async remove() {
      this.film = null;
    },
    async change(ops: unknown) {
      const r = apply(this.film!, ops as never, { newId: () => `n${Math.random().toString(36).slice(2, 6)}` });
      if (!r.ok) return { ok: false as const, why: 'invalid' as const, error: r.error };
      this.film = r.project;
      return { ok: true as const, project: r.project, changed: r.changed, replayed: false };
    },
    async makeStills() {
      return { ok: true as const, ids: [] };
    },
    given() {
      return words;
    },
  };
}

const PICTURES = ['the cat on the lantern room floor', 'hands turning the brass crank', 'the cat at the sea window', 'the boat pitching in the swell', 'a crate hauled up the steps', 'a tin plate beside the stove'];
/** The six lines of a told film: shot 2 is silent, shot 5 is the one a test changes. */
const LINES = ["The keeper's cat waited for the light.", '', 'The wind rose and the boat stayed away.', 'The supply boat comes when the tide allows.', 'Warm stove, a tin plate, and a happy cat.', 'Tonight, three crates and a tin plate of fish came up at 6pm.'];

function shotsWith(lines: string[]) {
  return PICTURES.map((picture, i) => ({ name: `Shot ${i + 1}`, picture, line: lines[i] ?? '', references: [] as string[] }));
}

describe('plan_film in a told film: a repeated line is asked again with what to write, then kept', () => {
  it('quotes both lines and the slot in the refusal, and keeps a repeat that says something new on the third try', async () => {
    const p = port(STORY);
    const shape = planShape({ request: STORY });
    const ctx = { shape, rate: 170, request: STORY };
    const lines = [...LINES];
    lines[4] = 'The cat sat by the stove with the keeper tea.'; // shares cat and keeper with shot 1: a repeat, but not the same line
    const input = { title: "The Keeper's Cat", shots: shotsWith(lines) };

    const first = await runFilmTool('plan_film', input, p, ctx);
    expect(first.isError).toBe(true);
    expect(first.text).toContain(`Shot 5 says what shot 1 already says. Shot 1 says: "The keeper's cat waited for the light.". Shot 5 says: "The cat sat by the stove with the keeper tea.".`);
    expect(first.text).toContain('Shot 5 is for this: Show the moment things change.');
    const second = await runFilmTool('plan_film', input, p, ctx);
    expect(second.isError).toBe(true);
    expect(p.film).toBeNull();

    const third = await runFilmTool('plan_film', input, p, ctx);
    expect(third.isError).toBeFalsy();
    expect(p.film!.shots[4]!.line).toBe('The cat sat by the stove with the keeper tea.');
  });

  it('drops a repeat that says the same thing again once asked twice, when no two shots in a row go silent', async () => {
    const p = port(STORY);
    const shape = planShape({ request: STORY });
    const ctx = { shape, rate: 170, request: STORY };
    const lines = [...LINES];
    lines[4] = 'Cat waited, the light waited.'; // the same words as shot 1 in other order
    const input = { title: "The Keeper's Cat", shots: shotsWith(lines) };
    await runFilmTool('plan_film', input, p, ctx);
    await runFilmTool('plan_film', input, p, ctx);
    const third = await runFilmTool('plan_film', input, p, ctx);
    expect(third.isError).toBeFalsy();
    expect(p.film!.shots[4]!.line).toBe('');
    expect(third.text).toContain('Shot 5 has no line, because it said what an earlier shot said.');
  });

  it('keeps a nearly identical repeat when dropping it would leave two shots in a row silent', async () => {
    const p = port(STORY);
    const shape = planShape({ request: STORY });
    const ctx = { shape, rate: 170, request: STORY };
    const lines = [...LINES];
    lines[3] = 'The cat waited for the light.'; // shot 4 now repeats shot 1 and shot 2 is silent: dropping shot 4 would silence two shots
    lines[4] = '';
    const input = { title: "The Keeper's Cat", shots: shotsWith(lines) };
    await runFilmTool('plan_film', input, p, ctx);
    await runFilmTool('plan_film', input, p, ctx);
    const third = await runFilmTool('plan_film', input, p, ctx);
    expect(third.isError).toBeFalsy();
    expect(p.film!.shots[3]!.line).toBe('The cat waited for the light.');
  });

  it('refuses two shots in a row with no line, and names them', async () => {
    const p = port(STORY);
    const shape = planShape({ request: STORY });
    const lines = [...LINES];
    lines[2] = '';
    const out = await runFilmTool('plan_film', { title: 'x', shots: shotsWith(lines) }, p, { shape, rate: 170, request: STORY });
    expect(out.isError).toBe(true);
    expect(out.text).toContain('Shots 2 and 3 have no line. This film is told by a storyteller');
  });
});

describe('plan_film repairs form and names every fault at once', () => {
  it('cuts a line too long for its shot to whole sentences, and saves it', async () => {
    const p = port(STORY);
    const shape = planShape({ request: STORY });
    const lines = [...LINES];
    lines[0] = 'The cat waits. The boat is late. It comes at last when the tide turns and the light is on.';
    const out = await runFilmTool('plan_film', { title: "The Keeper's Cat", shots: shotsWith(lines) }, p, { shape, rate: 170, request: STORY });
    expect(out.isError).toBeFalsy();
    expect(p.film!.shots[0]!.line).toBe('The cat waits. The boat is late.');
  });

  it('names the wrong count and the faults in the shots there are, in one refusal', async () => {
    const p = port(STORY);
    const shape = planShape({ request: STORY });
    const lines = [...LINES].slice(0, 5);
    lines[1] = '';
    lines[2] = '';
    const out = await runFilmTool('plan_film', { title: 'x', shots: shotsWith(lines).slice(0, 5) }, p, { shape, rate: 170, request: STORY });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/^Write 6 shots, one per slot, not 5\. The slots are:\n1 \(opening/);
    expect(out.text).toContain('Also fix these in the shots you wrote:');
    expect(out.text).toContain('Shots 2 and 3 have no line.');
  });
});

describe('plan_film for a story: invented times, figures and characters are allowed, a real contact is still checked', () => {
  it('saves a story whose lines carry a time and a number the person did not give', async () => {
    const p = port(STORY);
    const shape = planShape({ request: STORY });
    const out = await runFilmTool('plan_film', { title: 'The Keeper\'s Cat', shots: shotsWith(LINES) }, p, { shape, rate: 170, request: STORY });
    expect(out.isError).toBeFalsy();
    expect(out.text).toMatch(/^Made "The Keeper's Cat": 6 shots/);
    expect(p.film!.shots.map((x) => x.line)).toEqual(LINES);
  });

  it('still refuses an invented figure in an advert, as before', async () => {
    const p = port(ADVERT);
    const shape = planShape({ request: ADVERT });
    const lines = ['Fresh bread daily.', '', 'Open 6am.', '', 'Visit us.', 'Fresh bread at 3 stores.'];
    const out = await runFilmTool('plan_film', { title: 'Bakery', shots: shotsWith(lines) }, p, { shape, rate: 170, request: ADVERT });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/"3" in the line is not in the person's words|"6am" in the line is not in the person's words|"3 stores" in the line/);
  });

  it('still refuses a web address in a story, which is a real contact', async () => {
    const p = port(STORY);
    const shape = planShape({ request: STORY });
    const lines = [...LINES];
    lines[5] = 'Visit lighthouse-keepers.com for the crates.';
    const out = await runFilmTool('plan_film', { title: 'x', shots: shotsWith(lines) }, p, { shape, rate: 170, request: STORY });
    expect(out.isError).toBe(true);
    expect(out.text).toContain('is not in the person\'s words');
  });
});
