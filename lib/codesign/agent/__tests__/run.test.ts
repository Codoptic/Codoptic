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
    expect(history.at(-1)?.label.startsWith('Agent:')).toBe(true);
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
