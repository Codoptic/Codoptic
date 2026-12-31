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
  };
}

const SAID = 'A 15 second advert for our bakery. We bake fresh bread every morning, and our bread is baked fresh each day. Open on Hill Street.';

describe('plan_film asks again for a repeated line, at most twice, then drops it', () => {
  it('refuses a repeat on its own, twice, and then saves the shot with no line', async () => {
    const p = port(SAID);
    const shape = planShape({ request: SAID, kind: 'advert', seconds: 15 });
    const lines = ['Fresh bread every morning.', 'We bake with care.', 'Baked fresh every single morning.'];
    const make = () => shape.shots.map((s, i) => ({ name: `Shot ${s.index}`, picture: ['the bakery window at dawn', 'a tray of rolls cooling', 'a baker at the oven'][s.index - 1] ?? 'the street', line: s.index === 1 ? lines[0] : s.index === 3 ? lines[2] : lines[1] }));
    const ctx = { shape, rate: 170, request: SAID };

    const first = await runFilmTool('plan_film', { title: 'Bakery', shots: make() }, p, ctx);
    expect(first.isError).toBe(true);
    expect(first.text).toMatch(/^Fix these, then send plan_film again:\n- Shot 3 says what shot 1 already says: "Fresh bread every morning\.". Write shot 3 again with something new, or leave its line empty\.$/);
    const second = await runFilmTool('plan_film', { title: 'Bakery', shots: make() }, p, ctx);
    expect(second.isError).toBe(true);
    expect(p.film).toBeNull();

    const third = await runFilmTool('plan_film', { title: 'Bakery', shots: make() }, p, ctx);
    expect(third.isError).toBeFalsy();
    expect(p.film!.shots[2]!.line).toBe('');
    expect(p.film!.shots[0]!.line).toBe('Fresh bread every morning.');
  });
});
