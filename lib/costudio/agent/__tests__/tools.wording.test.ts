import { describe, expect, it } from 'vitest';
import { runFilmTool, type FilmPort } from '../tools';
import { planShape } from '../shape';
import { apply } from '../../ops';
import { project } from '../../__tests__/fixtures';
import type { Project } from '../../types';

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
      const r = apply(this.film!, ops, { newId: () => `n${Math.random().toString(36).slice(2, 6)}` });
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
    pictureMaker() {
      return false;
    },
  };
}

const SAID = 'A 30 second story for my kids about a harbour and a grey lighthouse. Fresh bread every morning on Hill Street.';

describe('plan_film: plain names, the person\'s spelling, and no invented claims', () => {
  it('replaces a role name with plain words, and writes the shot in the spelling the person used', async () => {
    const p = port(SAID);
    const shape = planShape({ request: SAID, kind: 'story', seconds: 10 });
    const shots = shape.shots.map((s) => ({
      name: s.index === 1 ? 'detail_1' : `Shot ${s.index}`,
      picture: s.index === 1 ? 'A grey harbor at dawn with a small boat' : `picture ${s.index} of the harbour`,
      line: s.index === 1 ? 'The harbour is quiet.' : '',
    }));
    const out = await runFilmTool('plan_film', { title: 'Harbour', shots }, p, { shape, rate: 170, request: SAID });
    expect(out.isError).toBeFalsy();
    expect(p.film!.shots[0]!.name).toBe('Grey harbour');
    expect(p.film!.shots[0]!.picture).toMatch(/harbour/);
    expect(p.film!.shots[0]!.picture).not.toMatch(/harbor/);
    expect(p.film!.shots[0]!.picture).toMatch(/grey/);
  });

  it('says no picture maker is set up, and never that pictures are being made', async () => {
    const said = 'A 15 second advert for our bakery on Hill Street. We bake bread every morning.';
    const p = port(said);
    const shape = planShape({ request: said, kind: 'advert', seconds: 15 });
    const shots = shape.shots.map((s) => ({ name: `Shot ${s.index}`, picture: ['the bakery window at dawn', 'a tray of rolls cooling', 'a baker at the oven'][s.index - 1] ?? 'the street', line: s.index === 1 ? 'We bake bread every morning.' : '' }));
    const out = await runFilmTool('plan_film', { title: 'Bakery', shots }, p, { shape, rate: 170, request: said });
    expect(out.isError).toBeFalsy();
    expect(out.text).toMatch(/^Made "Bakery": 3 shots, about 15 seconds/);
    expect(out.text).toContain('No picture maker is set up yet');
    expect(out.text).not.toMatch(/generat|being made/i);
  });

  it('refuses a claim the person did not give in an advert, and says what to take out', async () => {
    const said = 'A 15 second advert for our bakery on Hill Street. We bake bread every morning.';
    const p = port(said);
    const shape = planShape({ request: said, kind: 'advert', seconds: 15 });
    const shots = shape.shots.map((s) => ({ name: `Shot ${s.index}`, picture: `picture ${s.index} of the bakery`, line: s.index === 1 ? 'Proven bread, every morning.' : '' }));
    const out = await runFilmTool('plan_film', { title: 'Bakery', shots }, p, { shape, rate: 170, request: said });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/"proven" in the line is a claim the person did not give/);
    expect(p.film).toBeNull();
  });
});
