import { describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolSpec } from '@/lib/agent/providers/types';
import { filmSystemPrompt } from '../system';
import { runFilmTurn, type AgentEvent } from '../loop';
import { planShape } from '../shape';
import { project } from '../../__tests__/fixtures';
import type { FilmPort } from '../tools';
import type { Project } from '../../types';
import { apply } from '../../ops';

type Script = (messages: ChatMessage[]) => { text: string; calls: Array<{ id: string; name: string; input: Record<string, unknown> }> };

function scripted(turns: Script[]) {
  const seen: ChatMessage[][] = [];
  let n = 0;
  const stream = (messages: ChatMessage[], _tools: ToolSpec[], signal?: AbortSignal): AsyncIterable<ChatWithToolsStreamEvent> => ({
    async *[Symbol.asyncIterator]() {
      seen.push(messages.map((m) => ({ ...m })));
      if (signal?.aborted) return;
      const step = turns[Math.min(n++, turns.length - 1)]!(messages);
      const turn = { text: step.text, toolCalls: step.calls, stopReason: 'end_turn' } as unknown as AssistantTurn;
      yield { type: 'text_delta', delta: step.text } as ChatWithToolsStreamEvent;
      yield { type: 'final', turn } as ChatWithToolsStreamEvent;
    },
  });
  return { stream, seen };
}

function memoryPort(): FilmPort & { film: Project | null } {
  return {
    film: null,
    async read() {
      return this.film;
    },
    async create(input) {
      this.film = project({ id: 'p9', title: input.title, idea: input.idea, purpose: input.purpose, audience: input.audience, formats: input.formats, shots: [], references: [] });
      return this.film;
    },
    async remove() {
      this.film = null;
    },
    async change(ops) {
      const r = apply(this.film!, ops, { newId: () => 'nid' + Math.random().toString(36).slice(2, 6) });
      if (!r.ok) return { ok: false as const, why: 'invalid' as const, error: r.error };
      this.film = r.project;
      return { ok: true as const, project: r.project, changed: r.changed, replayed: false };
    },
    async makeStills() {
      return { ok: true as const, ids: [] };
    },
    given() {
      return 'A 30 second advert for Crumb. We open at dawn.';
    },
  };
}

const REQUEST = 'A 30 second advert for Crumb. We open at dawn.';
const goodShots = () =>
  planShape({ request: REQUEST }).shots.map((s) => ({ name: `Shot ${s.index}`, picture: `${['the bakery at dawn', 'a tray of rolls cooling', 'a baker at the oven', 'the shop door at dusk', 'flour on a bench', 'a window of pies'][s.index - 1] ?? 'the street'}`, line: s.role === 'hook' ? 'We open at dawn.' : '' }));

describe('runFilmTurn', () => {
  it('plans the film on the first message: one plan call, then the reply', async () => {
    const port = memoryPort();
    const shape = planShape({ request: REQUEST });
    const { stream } = scripted([
      () => ({ text: '', calls: [{ id: 'c1', name: 'plan_film', input: { title: 'Crumb', purpose: 'Get people in', audience: 'Locals', shots: goodShots() } }] }),
      () => ({ text: 'Made the film. Shot 1 opens with the dawn line.', calls: [] }),
    ]);
    const events: AgentEvent[] = [];
    const out = await runFilmTurn({ system: filmSystemPrompt(null, shape), user: REQUEST, port, ctx: { shape, rate: 170, request: REQUEST }, stream, emit: (e) => events.push(e) });
    expect(out.reason).toBe('answered');
    expect(port.film!.shots).toHaveLength(shape.shots.length);
    expect(events).toContainEqual({ type: 'tool', name: 'plan_film', ok: true, summary: expect.stringMatching(/^Made "Crumb"/) });
  });

  it('shows a refused plan to the model, which then sends a fixed one', async () => {
    const port = memoryPort();
    const shape = planShape({ request: REQUEST });
    const { stream, seen } = scripted([
      () => ({ text: '', calls: [{ id: 'c1', name: 'plan_film', input: { title: 'Crumb', shots: [{ picture: 'x' }] } }] }),
      () => ({ text: '', calls: [{ id: 'c2', name: 'plan_film', input: { title: 'Crumb', purpose: 'Get people in', audience: 'Locals', shots: goodShots() } }] }),
      () => ({ text: 'Done.', calls: [] }),
    ]);
    const out = await runFilmTurn({ system: filmSystemPrompt(null, shape), user: REQUEST, port, ctx: { shape, rate: 170, request: REQUEST }, stream });
    expect(out.reason).toBe('answered');
    const second = seen[1]!;
    const toolMessage = second.find((m) => m.role === 'tool');
    expect(toolMessage!.toolResults![0]!.isError).toBe(true);
    expect(toolMessage!.toolResults![0]!.content).toMatch(/^Write 6 shots/);
    expect(port.film).not.toBeNull();
  });

  it('chooses the change prompt once the film exists, and stops when asked', async () => {
    const port = memoryPort();
    port.film = project();
    expect(filmSystemPrompt(port.film, null)).toMatch(/change_film/);
    expect(filmSystemPrompt(null, planShape({ request: REQUEST }))).toMatch(/plan_film/);
    const ac = new AbortController();
    ac.abort();
    const { stream } = scripted([() => ({ text: 'x', calls: [] })]);
    const out = await runFilmTurn({ system: 's', user: 'make it shorter', port, ctx: { shape: null, rate: 170 }, stream, signal: ac.signal });
    expect(out.reason).toBe('stopped');
  });

  it('ends a turn that goes on too long, with a plain reason', async () => {
    const port = memoryPort();
    const { stream } = scripted([() => ({ text: '', calls: [{ id: 'x', name: 'read_film', input: {} }] })]);
    const out = await runFilmTurn({ system: 's', user: 'hi', port, ctx: { shape: null, rate: 170 }, stream, maxSteps: 3 });
    expect(out.reason).toBe('steps');
    expect(out.message).toMatch(/used all 3 steps/);
  });
});

describe('a change that was refused', () => {
  const line = (input: Record<string, unknown>): Script => () => ({ text: '', calls: [{ id: 'c', name: 'change_film', input }] });
  const says = (text: string): Script => () => ({ text, calls: [] });
  const withFilm = () => {
    const port = memoryPort();
    port.film = project();
    return port;
  };
  const run = async (port: ReturnType<typeof memoryPort>, turns: Script[]) => {
    const { stream, seen } = scripted(turns);
    return { out: await runFilmTurn({ system: 's', user: 'Change shot 1', port, ctx: { shape: null, rate: 170 }, stream }), seen };
  };

  it('is read when its fields are written flat, as models often do', async () => {
    const port = withFilm();
    const id = port.film!.shots[0]!.id;
    const { out } = await run(port, [line({ ops: [{ op: 'set_shot', id, line: 'She waits.' }] }), says('Done.')]);
    expect(port.film!.shots[0]!.line).toBe('She waits.');
    expect(out).toMatchObject({ reason: 'answered', text: 'Done.' });
  });

  it('is never answered with "Done": the model is told once, then the person is told the truth', async () => {
    const port = withFilm();
    const before = JSON.stringify(port.film);
    const { out, seen } = await run(port, [line({ ops: [{ op: 'set_shot', id: 'nope', line: 'She waits.' }] }), says('Done. The line is changed.')]);
    expect(JSON.stringify(port.film)).toBe(before);
    expect(seen.at(-1)!.at(-1)!.content).toMatch(/Nothing was saved/);
    expect(out.message).toMatch(/^Nothing was changed\. /);
    expect(`${out.text} ${out.message}`).not.toMatch(/Done|change_film|undefined/);
  });

  it('can be put right after the reminder, and then the answer stands', async () => {
    const port = withFilm();
    const id = port.film!.shots[0]!.id;
    const { out } = await run(port, [line({ ops: [{ op: 'set_shot', id: 'nope', line: 'x' }] }), says('Done.'), line({ ops: [{ op: 'set_shot', id, line: 'She waits.' }] }), says('The line of shot 1 is changed.')]);
    expect(out).toMatchObject({ reason: 'answered', text: 'The line of shot 1 is changed.' });
  });

  it('is not claimed when nothing was sent at all: the model is told, and then makes the change', async () => {
    const port = withFilm();
    const id = port.film!.shots[0]!.id;
    const { out, seen } = await run(port, [says('Done. The spoken line is now: "She waits."'), line({ ops: [{ op: 'set_shot', id, line: 'She waits.' }] }), says('Done.')]);
    expect(seen[1]!.at(-1)!.content).toMatch(/Nothing has been changed/);
    expect(port.film!.shots[0]!.line).toBe('She waits.');
    expect(out.text).toBe('Done.');
  });

  it('is corrected in the reply when the model claims it twice, and a plain answer is left alone', async () => {
    const twice = await run(withFilm(), [says('Done. The line is now changed.')]);
    expect(twice.out.text).toMatch(/Nothing in the film was changed this time\.$/);
    const plain = await run(withFilm(), [says('The film has two shots and runs 8 seconds.')]);
    expect(plain.seen).toHaveLength(1);
    expect(plain.out.text).toBe('The film has two shots and runs 8 seconds.');
  });
});
