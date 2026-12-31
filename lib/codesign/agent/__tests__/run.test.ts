import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import { buildSample } from '../../samples/build';
import { app } from '../../samples/app';
import { applyChange, createDesign, readDesign, readHistory } from '../../store';
import type { Board, DesignElement, DesignNode, DesignOp } from '../../types';
import { runAgentTurn } from '../run';
import { runTurnWithRepair } from '../repair';
import { readingOrder } from '../../order';
import type { AgentEvent, TurnStream } from '../loop';

/** The store writes under CODOPTIC_STATE_DIR; each run uses its own temporary folder, never the person's state. */
let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-run-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const call = (id: string, name: string, input: Record<string, unknown>): ToolCall => ({ id, name, input });

/** A model that plays scripted turns and records every message it was sent. */
function scripted(steps: Array<{ text: string; calls?: ToolCall[] }>) {
  const seen: ChatMessage[][] = [];
  let i = 0;
  const stream: TurnStream = async function* (messages) {
    seen.push(messages.map((m) => ({ ...m })));
    const step = steps[i++] ?? { text: '' };
    if (step.text) yield { type: 'text_delta', delta: step.text } as ChatWithToolsStreamEvent;
    const turn: AssistantTurn = { text: step.text, toolCalls: step.calls ?? [], stopReason: step.calls?.length ? 'tool_use' : 'end_turn' };
    yield { type: 'final', turn } as ChatWithToolsStreamEvent;
  };
  return { stream, seen };
}

/** A design with the sample app's three screens, saved through the store as a person would. */
async function savedDesign() {
  const sample = buildSample(app);
  const made = await createDesign({ title: 'Tidewater app' });
  const saved = await applyChange(made.id, { base: made.revision, by: 'person', ops: [...sample.design.pages.map((page) => ({ op: 'page.put', page })), ...sample.design.boards.map((board) => ({ op: 'board.add', board }))] as DesignOp[], label: 'Add the screens', requestId: `add-${made.id}` });
  if (!saved.ok) throw new Error('setup failed: ' + JSON.stringify(saved).slice(0, 300));
  const design = await readDesign(made.id);
  if (!design) throw new Error('setup failed');
  return design;
}

function firstTextElement(board: Board): DesignElement {
  const stack: DesignNode[] = [board.root];
  while (stack.length) {
    const node = stack.shift()!;
    if (!('tag' in node)) continue;
    if (node.children.some((c) => !('tag' in c))) return node;
    stack.push(...node.children);
  }
  throw new Error('the sample has no text element');
}

describe('a design conversation turn', () => {
  it('saves the turn as one agent step, and the design shows it', async () => {
    const design = await savedDesign();
    const { stream } = scripted([
      { text: '', calls: [call('c1', 'read_outline', {})] },
      { text: '', calls: [call('c2', 'set_tokens', { tokens: { 'colour-accent': '#aa3311' } })] },
      { text: 'Made the accent warmer. I assumed the same accent on every screen.' },
    ]);
    const events: AgentEvent[] = [];
    const outcome = await runAgentTurn(design.id, { message: 'Make the accent warmer' }, (e) => events.push(e), undefined, stream);
    expect(outcome.reason).toBe('answered');
    expect(outcome.saved?.ok).toBe(true);
    const after = await readDesign(design.id);
    expect(after?.tokens.find((t) => t.name === 'colour-accent')?.value).toBe('#aa3311');
    const history = await readHistory(design.id, design.revision);
    expect(history.at(-1)).toMatchObject({ by: 'agent' });
    expect(history.at(-1)?.label).toBe('Make the accent warmer');
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', name: 'set_tokens', ok: true }));
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'answered' });
  });

  it('tells the model about the words the person changed by hand', async () => {
    const design = await savedDesign();
    const board = design.boards[0]!;
    const target = firstTextElement(board);
    const hand = await applyChange(design.id, { base: design.revision, by: 'person', ops: [{ op: 'text', board: board.id, id: target.id, text: 'Hand written words' }], label: 'Reword', requestId: `hand-${design.id}` });
    expect(hand, 'the person edit was saved').toMatchObject({ ok: true });
    expect((await readHistory(design.id, design.revision)).map((e) => [e.by, e.touched])).toEqual([['person', [`el:${target.id}`]]]);
    const { stream, seen } = scripted([{ text: 'Noted the new words.' }]);
    await runAgentTurn(design.id, { message: 'Check the copy', boardId: board.id, lastSeenRevision: design.revision }, () => undefined, undefined, stream);
    const system = seen[0]!.find((m) => m.role === 'system')?.content ?? '';
    expect(system).toContain(`Changed by hand since you last looked: ${target.id}`);
    expect(system).toContain('Open board:');
  });

  it('a save refused as stale sends the present state back, and the model redoes its change', async () => {
    const design = await savedDesign();
    const board = design.boards[0]!;
    const target = firstTextElement(board);
    let calls = 0;
    let redoMessages: ChatMessage[] = [];
    const stream: TurnStream = async function* (messages) {
      calls++;
      if (calls === 1) {
        // The person edits the same words while the agent is still working.
        const hand = await applyChange(design.id, { base: design.revision, by: 'person', ops: [{ op: 'text', board: board.id, id: target.id, text: 'Hand written' }], label: 'Reword', requestId: `hand-${design.id}` });
        if (!hand.ok) throw new Error('setup failed');
        yield { type: 'final', turn: { text: '', toolCalls: [call('c1', 'change_elements', { board: board.id, changes: [{ id: target.id, text: 'Agent words' }] })], stopReason: 'tool_use' } } as ChatWithToolsStreamEvent;
        return;
      }
      if (calls === 2) {
        // The refusal reaches the model in this same conversation: it reads the present words and redoes its change.
        redoMessages = messages.map((m) => ({ ...m }));
        yield { type: 'final', turn: { text: '', toolCalls: [call('c2', 'change_elements', { board: board.id, changes: [{ id: target.id, text: 'Agent words, redone' }] })], stopReason: 'tool_use' } } as ChatWithToolsStreamEvent;
        return;
      }
      yield { type: 'final', turn: { text: 'Redone on the present words.', toolCalls: [], stopReason: 'end_turn' } } as ChatWithToolsStreamEvent;
    };
    const outcome = await runAgentTurn(design.id, { message: 'Reword the title' }, () => undefined, undefined, stream);
    expect(outcome.saved?.ok).toBe(true);
    const redo = redoMessages.filter((m) => m.role === 'user').at(-1)?.content ?? '';
    expect(redo).toContain('was not saved');
    expect(redo).toContain('Their present state');
    expect(redo).toContain('Hand written');
  });

  it('stops at once and saves nothing when the person presses Stop', async () => {
    const design = await savedDesign();
    const controller = new AbortController();
    const hang: TurnStream = async function* (_m, _t, signal) {
      await new Promise<void>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
      yield undefined as never;
    };
    const pending = runAgentTurn(design.id, { message: 'Change everything' }, () => undefined, controller.signal, hang);
    controller.abort();
    const outcome = await pending;
    expect(outcome.reason).toBe('stopped');
    expect((await readDesign(design.id))?.revision).toBe(design.revision);
  });

  it('reports a design that does not exist', async () => {
    const outcome = await runAgentTurn('0123456789abcdef', { message: 'Hello' }, () => undefined, undefined, scripted([]).stream);
    expect(outcome).toMatchObject({ reason: 'missing' });
  });
});

describe('what the person is told at the end of a turn', () => {
  it('sends the finished reply once, then says the turn is done', async () => {
    const design = await savedDesign();
    const { stream } = scripted([
      { text: '', calls: [call('c1', 'set_tokens', { tokens: { 'colour-accent': '#aa3311' } })] },
      { text: 'Made the accent warmer.' },
    ]);
    const events: AgentEvent[] = [];
    await runTurnWithRepair(design.id, { message: 'Make the accent warmer' }, (e) => events.push(e), undefined, undefined, stream);
    const ends = events.filter((e) => e.type === 'reply' || e.type === 'done');
    expect(ends.map((e) => e.type)).toEqual(['reply', 'done']);
    expect(events.at(-1)?.type).toBe('done');
    expect(ends[0]).toMatchObject({ text: expect.stringContaining('Made the accent warmer.') });
  }, 120_000);

  it('gives the boards a plan still owes one more try, and names one that cannot be drawn', async () => {
    const made = await createDesign({ title: 'Brightwell' });
    const calls: string[] = [];
    let planned = false;
    // The writers of single boards are told their board in the system text: Problem is written, Ask never is.
    const stream: TurnStream = async function* (messages) {
      const system = messages[0]?.content ?? '';
      const say = (text: string, toolCalls: ToolCall[] = []) => ({ type: 'final', turn: { text, toolCalls, stopReason: toolCalls.length ? 'tool_use' : 'end_turn' } as AssistantTurn }) as ChatWithToolsStreamEvent;
      const board = /"(Problem|Ask)"/.exec(system)?.[1];
      if (board) {
        calls.push(board);
        yield board === 'Problem' ? say('', [call(`p${calls.length}`, 'fill_board', { content: { title: 'Growers water blind', lead: 'No one can see how dry the ground is.' } })]) : say('I would rather not.');
      } else if (!planned) {
        planned = true;
        yield say('', [call('c1', 'plan_design', { kind: 'deck', title: 'Brightwell', theme: 'ink-mint', boards: [{ name: 'Problem', purpose: 'The problem', layout: 'slide-section', size: 'slide' }, { name: 'Ask', purpose: 'The ask', layout: 'slide-closing-action', size: 'slide' }] })]);
      } else yield say('Your deck is ready.');
    };
    const outcome = await runAgentTurn(made.id, { message: 'A short pitch deck for soil sensors' }, () => undefined, undefined, stream);
    expect((await readDesign(made.id))?.boards.map((b) => b.name)).toContain('Problem');
    expect(calls.filter((name) => name === 'Ask').length).toBeGreaterThan(3);
    expect(outcome.missing).toEqual(['Ask']);
    expect(outcome.text).toContain('Not drawn yet: Ask.');
  }, 60_000);

  it('puts a board drawn on the second try in its planned place in the row', async () => {
    const made = await createDesign({ title: 'Brightwell' });
    let planned = false;
    let tries = 0;
    const stream: TurnStream = async function* (messages) {
      const system = messages[0]?.content ?? '';
      const say = (text: string, toolCalls: ToolCall[] = []) => ({ type: 'final', turn: { text, toolCalls, stopReason: toolCalls.length ? 'tool_use' : 'end_turn' } as AssistantTurn }) as ChatWithToolsStreamEvent;
      const board = /"(Opening|Problem)"/.exec(system)?.[1];
      if (board) {
        if (board === 'Opening') tries += 1;
        yield board === 'Problem' || tries > 3 ? say('', [call(`w${board}${tries}`, 'fill_board', { content: { title: board === 'Problem' ? 'Growers water blind' : 'Soil sensors' } })]) : say('Not yet.');
      } else if (!planned) {
        planned = true;
        yield say('', [call('c1', 'plan_design', { kind: 'deck', title: 'Brightwell', theme: 'ink-mint', boards: [{ name: 'Opening', purpose: 'The cover', layout: 'slide-section', size: 'slide' }, { name: 'Problem', purpose: 'The problem', layout: 'slide-section', size: 'slide' }] })]);
      } else yield say('Your deck is ready.');
    };
    const outcome = await runAgentTurn(made.id, { message: 'A short pitch deck for soil sensors' }, () => undefined, undefined, stream);
    const boards = (await readDesign(made.id))!.boards;
    expect(outcome.missing).toEqual([]);
    expect(boards.map((b) => b.name)).toEqual(['Problem', 'Opening']);
    expect(readingOrder(boards).map((b) => b.name)).toEqual(['Opening', 'Problem']);
  }, 60_000);

  it('answers with the last words of the turn, and keeps the words between changes as their own paragraphs', async () => {
    const design = await savedDesign();
    const { stream } = scripted([
      { text: 'I will change the accent.', calls: [call('c1', 'set_tokens', { tokens: { 'colour-accent': '#aa3311' } })] },
      { text: 'The accent is warmer now.' },
    ]);
    let streamed = '';
    const outcome = await runAgentTurn(design.id, { message: 'Make the accent warmer' }, (e) => { if (e.type === 'text') streamed += e.delta; }, undefined, stream);
    expect(streamed).toContain('I will change the accent.\n\nThe accent is warmer now.');
    expect(outcome.text).not.toContain('I will change');
    expect(outcome.text).toContain('The accent is warmer now.');
  });
});

describe('with no model set up', () => {
  it('says only that a model is needed, and nothing about the boards', async () => {
    const made = await createDesign({ title: 'Open day' });
    const events: AgentEvent[] = [];
    await runTurnWithRepair(made.id, { message: 'A poster for Miller Street Bakery on 7 March at 8 am.', providerId: 'openai' } as Parameters<typeof runTurnWithRepair>[1], (e) => events.push(e));
    expect(events.filter((e) => e.type === 'reply')).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'done', code: 'no_model' });
  });
});
