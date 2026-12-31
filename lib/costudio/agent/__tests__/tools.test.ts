import { describe, expect, it } from 'vitest';
import { runFilmTool, TOOL_SPECS, type FilmPort } from '../tools';
import { planShape } from '../shape';
import { apply } from '../../ops';
import { project, shot } from '../../__tests__/fixtures';
import type { Project } from '../../types';

/** A port that keeps the film in memory and applies changes with the real ops. */
function memoryPort(start: Project | null, words = ''): FilmPort & { film: Project | null; removed: string[] } {
  const port = {
    film: start,
    removed: [] as string[],
    async read() {
      return this.film;
    },
    async create(input: { idea: string; title: string; purpose: string; audience: string; formats: Project['formats'] }) {
      this.film = project({ id: 'p9', title: input.title, idea: input.idea, purpose: input.purpose, audience: input.audience, formats: input.formats, shots: [], references: [] });
      return this.film;
    },
    async remove(id: string) {
      this.removed.push(id);
      this.film = null;
    },
    async change(ops: unknown) {
      const r = apply(this.film!, ops, { newId: () => `n${Math.random().toString(36).slice(2, 6)}` });
      if (!r.ok) return { ok: false as const, why: 'invalid' as const, error: r.error };
      this.film = r.project;
      return { ok: true as const, project: r.project, changed: r.changed, replayed: false };
    },
    async makeStills() {
      return { ok: true as const, ids: ['j1'] };
    },
    given() {
      return words;
    },
  };
  return port;
}

const SAID = 'A 30 second advert for Crumb, our bakery on Main Street. We open at dawn. Fresh bread every morning.';

describe('plan_film', () => {
  it('refuses a plan with the wrong number of shots, and names the slots still owed', async () => {
    const port = memoryPort(null, SAID);
    const ctx = { shape: planShape({ request: SAID }), rate: 170 };
    const out = await runFilmTool('plan_film', { title: 'Crumb', shots: [{ picture: 'the door' }] }, port, ctx);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/^Write 6 shots, one per slot, not 1\./);
    expect(port.film).toBeNull();
  });

  it('a plan that cannot be saved leaves the film the start page made where it is', async () => {
    const port = memoryPort(project({ id: 'p1', shots: [], references: [] }), SAID);
    port.change = async () => ({ ok: false as const, why: 'invalid' as const, error: 'Not saved.' }) as never;
    const shape = planShape({ request: SAID });
    const pictures = ['a loaf on a board', 'an empty street', 'an oven door', 'flour on hands', 'a full basket', 'a paper bag'];
    const out = await runFilmTool('plan_film', { title: 'Crumb', shots: shape.shots.map((s) => ({ name: `Shot ${s.index}`, picture: pictures[s.index - 1], line: '' })) }, port, { shape, rate: 170 });
    expect(out).toEqual({ text: 'Not saved.', isError: true });
    expect(port.removed).toEqual([]);
    expect(port.film?.id).toBe('p1');
  });

  it('makes the film when the shots fit, and says what it still needs from the person', async () => {
    const port = memoryPort(null, SAID);
    const shape = planShape({ request: SAID });
    const shots = shape.shots.map((s) => ({
      name: `Shot ${s.index}`,
      picture: `picture ${s.index} of the bakery, ${s.role}`,
      line: s.role === 'hook' ? 'Fresh bread every morning.' : '',
    }));
    const out = await runFilmTool('plan_film', { title: 'Crumb', purpose: 'Get people in', audience: 'Locals', look: 'warm', shots }, port, { shape, rate: 170 });
    expect(out.isError).toBeFalsy();
    expect(port.film!.shots).toHaveLength(6);
    expect(port.film!.shots[0]!.line).toBe('Fresh bread every morning.');
    expect(port.film!.shots[5]!.move).toBe('hold');
    expect(out.text).toMatch(/^Made "Crumb": 6 shots/);
  });

  it('plans into the empty film the start page made, and keeps the shape the person chose', async () => {
    const empty = project({ id: 'p7', title: 'Untitled film', idea: SAID, shots: [], references: [], formats: ['9:16'] });
    const port = memoryPort(empty, SAID);
    const shape = planShape({ request: SAID, seconds: 30 });
    const shots = shape.shots.map((s) => ({ name: `Shot ${s.index}`, picture: `picture ${s.index} of the bakery, ${s.role}`, line: '' }));
    const out = await runFilmTool('plan_film', { title: 'Crumb', shots }, port, { shape, rate: 170 });
    expect(out.isError).toBeFalsy();
    expect(port.film!.id).toBe('p7');
    expect(port.film!.formats).toEqual(['9:16']);
    expect(port.film!.shots).toHaveLength(shape.shots.length);
  });

  it('refuses to plan over a film that already has shots', async () => {
    const port = memoryPort(project({ id: 'p8', shots: [{ id: 'a', name: 'A', scene: '', picture: 'x', action: '', references: [], line: '', title: null, seconds: 4, move: 'hold', cut: 'cut', takes: [], still: null, clip: null }], references: [] }), SAID);
    const shape = planShape({ request: SAID });
    const out = await runFilmTool('plan_film', { title: 'Crumb', shots: [] }, port, { shape, rate: 170 });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/already has shots/);
  });

  it('refuses a line with a fact the person did not give, and saves nothing', async () => {
    const port = memoryPort(null, SAID);
    const shape = planShape({ request: SAID });
    const shots = shape.shots.map((s) => ({ picture: `picture ${s.index}`, line: s.index === 1 ? 'Winners of 12 awards.' : '' }));
    const out = await runFilmTool('plan_film', { title: 'Crumb', shots }, port, { shape, rate: 170 });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/Fix these, then send plan_film again/);
    expect(out.text).toMatch(/"12" in the line is not in the person's words/);
    expect(port.film).toBeNull();
  });

  it('refuses a second plan once the film exists', async () => {
    const port = memoryPort(project(), SAID);
    const out = await runFilmTool('plan_film', { title: 'x', shots: [] }, port, { shape: planShape({ request: SAID }), rate: 170 });
    expect(out).toEqual({ text: 'This film already has shots. Use change_film to change it.', isError: true });
  });
});

describe('change_film, read_film, make_stills', () => {
  it('applies a change, and refuses one that does not fit with the reason', async () => {
    const port = memoryPort(project(), SAID);
    const ok = await runFilmTool('change_film', { ops: [{ op: 'set_shot', id: 's1', fields: { move: 'pan_left' } }] }, port, { shape: null, rate: 170 });
    expect(ok.isError).toBeFalsy();
    expect(port.film!.shots[0]!.move).toBe('pan_left');
    const bad = await runFilmTool('change_film', { ops: [{ op: 'set_shot', id: 'zz', fields: {} }] }, port, { shape: null, rate: 170 });
    expect(bad).toMatchObject({ isError: true, text: 'There is no shot "zz". The shots are 1 to 3: s1, s2, s3.' });
  });

  it('reads the film in a short form the model can use, and makes pictures for the shots asked for', async () => {
    const port = memoryPort(project(), SAID);
    const read = await runFilmTool('read_film', {}, port, { shape: null, rate: 170 });
    expect(read.text).toMatch(/^Bakery/);
    expect(read.text).toMatch(/s1/);
    const made = await runFilmTool('make_stills', { shots: ['s1'] }, port, { shape: null, rate: 170 });
    expect(made.text).toMatch(/Making 1 picture/);
  });

  it('keeps tool descriptions short and each tool to few arguments', () => {
    expect(TOOL_SPECS.map((t) => t.name)).toEqual(['read_film', 'plan_film', 'change_film', 'make_stills', 'make_clips']);
    for (const t of TOOL_SPECS) expect(t.description.length).toBeLessThan(220);
  });
});

describe('make_clips', () => {
  const film = () => project({ id: 'p1', references: [], shots: [shot('a', { action: '' }), shot('b', { action: 'Rain falls.' })] });

  it('saves what moves in a shot before its clip is asked for, and takes plain ids too', async () => {
    const asked: (string[] | undefined)[] = [];
    const port = { ...memoryPort(film()), makeClips: async (shots: string[] | undefined) => (asked.push(shots), { ok: true as const, ids: shots ?? [] }) };
    const out = await runFilmTool('make_clips', { shots: [{ id: 'a', moves: 'The cat turns its head.' }, 'b'] }, port, { shape: null, rate: 170 });
    expect(out.isError).toBeFalsy();
    expect(asked).toEqual([['a', 'b']]);
    const now = await port.read();
    expect(now!.shots.map((s) => s.action)).toEqual(['The cat turns its head.', 'Rain falls.']);
  });

  it('asks for every shot with a picture when none is named', async () => {
    const asked: (string[] | undefined)[] = [];
    const port = { ...memoryPort(film()), makeClips: async (shots: string[] | undefined) => (asked.push(shots), { ok: true as const, ids: ['x'] }) };
    await runFilmTool('make_clips', {}, port, { shape: null, rate: 170 });
    expect(asked).toEqual([undefined]);
  });
});

describe('change_film with music', () => {
  it('changes the music in one field, with no ops', async () => {
    const seen: unknown[] = [];
    const port = { ...memoryPort(project({ id: 'p1', shots: [], references: [] })), setMusic: async (choice: unknown) => (seen.push(choice), { ok: true as const, project: project({ id: 'p1' }), changed: ['music'], replayed: false }) };
    const out = await runFilmTool('change_film', { music: 'Driving' }, port, { shape: null, rate: 170 });
    expect(out.isError).toBeFalsy();
    expect(seen).toEqual([{ mood: 'driving' }]);
    expect(out.text).toContain('music');
  });

  it('reads "another" as a new version, and "no music" as off', async () => {
    const seen: unknown[] = [];
    const port = { ...memoryPort(project({ id: 'p1', shots: [], references: [] })), setMusic: async (choice: unknown) => (seen.push(choice), { ok: true as const, project: project({ id: 'p1' }), changed: [], replayed: false }) };
    await runFilmTool('change_film', { music: 'another' }, port, { shape: null, rate: 170 });
    await runFilmTool('change_film', { music: 'no music' }, port, { shape: null, rate: 170 });
    expect(seen).toEqual([{}, { off: true }]);
  });

  it('answers a mood it does not know with the choices, and changes nothing', async () => {
    const port = { ...memoryPort(project({ id: 'p1', shots: [], references: [] })), setMusic: async () => { throw new Error('should not change'); } };
    const out = await runFilmTool('change_film', { music: 'jazzy' }, port, { shape: null, rate: 170 });
    expect(out.isError).toBe(true);
    expect(out.text).toContain('warm, bright, calm, driving or tender');
  });

  it('asks for ops or music when it has neither', async () => {
    const port = memoryPort(project({ id: 'p1', shots: [], references: [] }));
    const out = await runFilmTool('change_film', {}, port, { shape: null, rate: 170 });
    expect(out.isError).toBe(true);
  });
});
