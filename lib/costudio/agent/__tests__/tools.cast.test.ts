import { describe, expect, it } from 'vitest';
import { runFilmTool, type FilmPort } from '../tools';
import { planShape } from '../shape';
import { apply } from '../../ops';
import { project } from '../../__tests__/fixtures';
import type { Project } from '../../types';
import { RECORDED } from './recorded';

function port(words: string): FilmPort & { film: Project | null } {
  const p = {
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
  return p;
}

describe('plan_film fills in the cast the model left out', () => {
  it('saves the cat, the captain and the boat as references, and each shot names the ones it shows', async () => {
    const r2 = RECORDED.find((r) => r.name === 'plan-2')!;
    const words = r2.idea;
    const shape = planShape({ request: words, kind: 'story', seconds: 45 });
    // The recorded lines are longer than their 4-second shots allow (checks.ts refuses that). Trim each to what its shot can carry,
    // so this test is about the cast alone.
    const shots = r2.shots.map((s, i) => ({ name: s.name, picture: s.picture, line: s.line.split(" ").slice(0, Math.floor((shape.shots[i]!.seconds * 170) / 60)).join(" "), references: [] as string[] }));
    const p = port(words);
    const out = await runFilmTool('plan_film', { title: r2.title, purpose: r2.purpose, audience: r2.audience, look: r2.look, shots }, p, { shape, rate: 170, request: words });
    expect(out.isError).toBeFalsy();
    const names = p.film!.references.map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(['Barnaby the cat', 'Captain', 'Boat']));
    const cat = p.film!.references.find((r) => r.name === 'Barnaby the cat')!;
    expect(p.film!.shots[0]!.references).toContain(cat.id);
    expect(p.film!.shots[1]!.references).not.toContain(cat.id);
    const boat = p.film!.references.find((r) => r.name === 'Boat')!;
    expect(p.film!.shots[2]!.references).toContain(boat.id);
  });
});
