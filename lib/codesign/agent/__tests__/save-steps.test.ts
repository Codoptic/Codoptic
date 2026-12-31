import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import { buildSample } from '../../samples/build';
import { app } from '../../samples/app';
import { applyChange, createDesign, readDesign, readHistory } from '../../store';
import type { Design, DesignElement, DesignOp } from '../../types';
import { runAgentTurn } from '../run';
import type { TurnStream } from '../loop';
import type { AgentEvent } from '../loop';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-steps-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const call = (id: string, name: string, input: Record<string, unknown>): ToolCall => ({ id, name, input });

async function savedApp(): Promise<string> {
  const { design } = buildSample(app);
  const made = await createDesign({ title: 'Steps check' });
  const ops = [...design.tokens.map((token) => ({ op: 'token.put', token })), ...design.pages.map((page) => ({ op: 'page.put', page })), ...design.boards.map((board) => ({ op: 'board.add', board }))] as DesignOp[];
  const saved = await applyChange(made.id, { base: made.revision, by: 'person', ops, label: 'Add', requestId: `steps-${made.id}` });
  if (!saved.ok) throw new Error('setup');
  return made.id;
}

const tokenValue = (d: Design | null, name: string) => d?.tokens.find((t) => t.name === name)?.value;

/** A model that plays steps; `between` runs before a given step, to act as the person in the middle of a turn. */
function playing(steps: Array<{ text?: string; calls?: ToolCall[]; fail?: string; between?: () => Promise<void> }>): TurnStream {
  let i = 0;
  return async function* (_messages: ChatMessage[]) {
    const step = steps[i++] ?? { text: '' };
    if (step.between) await step.between();
    if (step.fail) throw new Error(step.fail);
    const turn: AssistantTurn = { text: step.text ?? '', toolCalls: step.calls ?? [], stopReason: step.calls?.length ? 'tool_use' : 'end_turn' };
    yield { type: 'final', turn } as ChatWithToolsStreamEvent;
  };
}

/** The first element on the board that holds words, found by walking the tree. */
function firstWordsElementId(d: Design): string {
  const stack: DesignElement[] = [d.boards[0]!.root];
  while (stack.length) {
    const node = stack.shift()!;
    if (!('tag' in node)) continue;
    if (node.children.some((c) => !('tag' in c))) return node.id;
    stack.push(...node.children.filter((c): c is DesignElement => 'tag' in c));
  }
  throw new Error('no words on the first board');
}

describe('saves are made as the turn goes (j) and re-read before each save (l)', () => {
  it('keeps what was made when the model fails in a later step, and says so', async () => {
    const id = await savedApp();
    const stream = playing([
      { calls: [call('c1', 'set_tokens', { tokens: { 'colour-accent': '#123456' } })] },
      { fail: 'The provider dropped the connection.' },
    ]);
    const outcome = await runAgentTurn(id, { message: 'make the accent navy' }, () => {}, undefined, stream);
    expect(tokenValue(await readDesign(id), 'colour-accent')).toBe('#123456');
    expect(outcome.message ?? '').toMatch(/kept/i);
  });

  it("keeps a person's edit that happens between two steps of a turn", async () => {
    const id = await savedApp();
    const stream = playing([
      { calls: [call('c1', 'set_tokens', { tokens: { 'colour-accent': '#111111' } })] },
      {
        between: async () => {
          const d = (await readDesign(id))!;
          await applyChange(id, { base: d.revision, by: 'person', ops: [{ op: 'text', board: d.boards[0]!.id, id: firstWordsElementId(d), text: 'Hand written words' }], label: 'Reword', requestId: `hand-${Date.now()}` });
        },
        calls: [call('c2', 'set_tokens', { tokens: { 'colour-muted': '#222222' } })],
      },
      { text: 'Done.' },
    ]);
    const outcome = await runAgentTurn(id, { message: 'two changes' }, () => {}, undefined, stream);
    const after = (await readDesign(id))!;
    expect(tokenValue(after, 'colour-accent')).toBe('#111111');
    expect(tokenValue(after, 'colour-muted')).toBe('#222222');
    expect(JSON.stringify(after)).toContain('Hand written words');
    expect(outcome.saved?.ok).toBe(true);
  });

  it("joins a turn's saves into one History step", async () => {
    const id = await savedApp();
    const before = (await readDesign(id))!;
    const stream = playing([
      { calls: [call('c1', 'set_tokens', { tokens: { 'colour-accent': '#121212' } })] },
      { calls: [call('c2', 'set_tokens', { tokens: { 'colour-muted': '#343434' } })] },
      { text: 'Done.' },
    ]);
    await runAgentTurn(id, { message: 'two colours' }, () => {}, undefined, stream);
    const agent = (await readHistory(id, before.revision)).filter((h) => h.by === 'agent');
    // Two saves in one request: same merge key, and the second follows the first, so the store shows them as one step.
    expect(agent).toHaveLength(2);
    expect(agent[0]!.merge).toBeDefined();
    expect(agent[1]!.merge).toBe(agent[0]!.merge);
    expect(agent[1]!.revision).toBe(agent[0]!.revision + 1);
    expect(agent.every((h) => h.label === 'two colours')).toBe(true);
  });

  it('saves a new board once, under the id the model was given', async () => {
    const id = await savedApp();
    const before = (await readDesign(id))!;
    const stream = playing([
      { calls: [call('c1', 'write_board', { name: 'Poster', kind: 'poster', width: 600, height: 800, html: '<div><h1>Jazz night</h1></div>' })] },
      { calls: [call('c2', 'set_tokens', { tokens: { 'colour-accent': '#222222' } })] },
      { text: 'Done.' },
    ]);
    const events: AgentEvent[] = [];
    const sent: ChatMessage[][] = [];
    const heard: TurnStream = (messages, ...rest) => { sent.push(structuredClone(messages)); return stream(messages, ...rest); };
    await runAgentTurn(id, { message: 'a poster' }, (e) => events.push(e), undefined, heard);
    const after = (await readDesign(id))!;
    const added = after.boards.filter((b) => !before.boards.some((o) => o.id === b.id));
    expect(added).toHaveLength(1);
    expect(added[0]!.id).not.toMatch(/-\d+$/);
    const said = events.find((e) => e.type === 'tool' && e.name === 'write_board');
    const given = sent.flat().flatMap((message) => message.toolResults ?? []).find((result) => result.toolCallId === 'c1');
    expect(given?.content).toContain(added[0]!.id);
    // The person reads the board's name, never its id.
    expect(said && 'summary' in said ? said.summary : '').toContain('Poster');
    expect(said && 'summary' in said ? said.summary : '').not.toContain(added[0]!.id);
  });

  it('refuses a board that carries a bracketed placeholder, and adds nothing', async () => {
    const id = await savedApp();
    const before = (await readDesign(id))!;
    const stream = playing([
      { calls: [call('c1', 'write_board', { name: 'Price', kind: 'document', width: 600, height: 800, html: '<p>Price [PLACEHOLDER: monthly]</p>' })] },
      { text: 'Done.' },
    ]);
    const events: AgentEvent[] = [];
    await runAgentTurn(id, { message: 'a price page' }, (e) => events.push(e), undefined, stream);
    const after = (await readDesign(id))!;
    expect(after.boards.length).toBe(before.boards.length);
    const tool = events.find((e) => e.type === 'tool' && e.name === 'write_board');
    expect(tool && 'ok' in tool ? tool.ok : true).toBe(false);
  });

  it('a model that refuses pictures is run again without them, and the turn still saves', async () => {
    const id = await savedApp();
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    let calls = 0;
    const stream: TurnStream = async function* (messages) {
      if (messages.some((m) => (m.images?.length ?? 0) > 0)) throw new Error('HTTP 400: Received multimodal data but multimodal processing is not enabled.');
      calls++;
      if (calls === 1) {
        yield { type: 'final', turn: { text: '', toolCalls: [call('c1', 'set_tokens', { tokens: { 'colour-accent': '#345678' } })], stopReason: 'tool_use' } } as ChatWithToolsStreamEvent;
        return;
      }
      yield { type: 'final', turn: { text: 'Done.', toolCalls: [], stopReason: 'end_turn' } } as ChatWithToolsStreamEvent;
    };
    const outcome = await runAgentTurn(id, { message: 'use this picture', attachments: [{ name: 'ref.png', data: png }] }, () => {}, undefined, stream);
    expect(outcome.reason).toBe('answered');
    expect(tokenValue(await readDesign(id), 'colour-accent')).toBe('#345678');
    expect((outcome.refusals ?? []).join(' ')).toMatch(/could not see the attached picture/);
  });

  it("a board written with the page's own style keeps that look on its root", async () => {
    const id = await savedApp();
    const before = (await readDesign(id))!;
    const page = '<style>body{background:#0b1d2a;padding:24px;margin:0}</style><h1>Night</h1>';
    const stream = playing([
      { calls: [call('c1', 'write_board', { name: 'Dark', kind: 'slide', width: 960, height: 540, html: page })] },
      { text: 'Done.' },
    ]);
    await runAgentTurn(id, { message: 'a dark slide' }, () => {}, undefined, stream);
    const after = (await readDesign(id))!;
    const added = after.boards.find((b) => !before.boards.some((o) => o.id === b.id));
    expect(added).toBeDefined();
    expect(added!.root.style['background-color']).toBe('rgb(11, 29, 42)');
    expect(added!.root.style['padding-left']).toBe('24px');
  }, 60_000);
});
