import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import { buildSample } from '../../samples/build';
import { app } from '../../samples/app';
import { applyChange, createDesign, readDesign, undoStep } from '../../store';
import type { DesignOp } from '../../types';
import { runAgentTurn } from '../run';
import type { TurnStream } from '../loop';
import { undoFromChat } from '../undo';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-edits-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const call = (id: string, name: string, input: Record<string, unknown>): ToolCall => ({ id, name, input });

function scripted(steps: Array<{ text: string; calls?: ToolCall[] }>) {
  let i = 0;
  const stream: TurnStream = async function* (_messages: ChatMessage[]) {
    const step = steps[i++] ?? { text: '' };
    if (step.text) yield { type: 'text_delta', delta: step.text } as ChatWithToolsStreamEvent;
    const turn: AssistantTurn = { text: step.text, toolCalls: step.calls ?? [], stopReason: step.calls?.length ? 'tool_use' : 'end_turn' };
    yield { type: 'final', turn } as ChatWithToolsStreamEvent;
  };
  return stream;
}

async function savedApp(): Promise<string> {
  const { design } = buildSample(app);
  const made = await createDesign({ title: 'Edit check' });
  const ops = [...design.tokens.map((token) => ({ op: 'token.put', token })), ...design.pages.map((page) => ({ op: 'page.put', page })), ...design.boards.map((board) => ({ op: 'board.add', board }))] as DesignOp[];
  const saved = await applyChange(made.id, { base: made.revision, by: 'person', ops, label: 'Add', requestId: `edit-${made.id}` });
  if (!saved.ok) throw new Error('setup');
  return made.id;
}

const tokenMap = (d: Awaited<ReturnType<typeof readDesign>>) => Object.fromEntries((d?.tokens ?? []).map((t) => [t.name, t.value]));

describe('edits in words, on a real design', () => {
  it('"use our colours" changes only the two colour tokens asked for', async () => {
    const id = await savedApp();
    const before = (await readDesign(id))!;
    const stream = scripted([
      { text: '', calls: [call('c1', 'set_tokens', { tokens: { 'colour-ink': '#123B5D', 'colour-accent': '#F2A541' } })] },
      { text: 'Set the ink and the accent to your two colours.' },
    ]);
    const outcome = await runAgentTurn(id, { message: 'use our colours #123B5D and #F2A541' }, () => {}, undefined, stream);
    expect(outcome.saved?.ok).toBe(true);
    const after = (await readDesign(id))!;
    const changed = Object.keys(tokenMap(after)).filter((k) => tokenMap(after)[k] !== tokenMap(before)[k]);
    expect(changed.sort()).toEqual(['colour-accent', 'colour-ink']);
    expect(after.boards).toEqual(before.boards);
  });

  it('"make it warmer" touches the tokens and leaves every board as it was', async () => {
    const id = await savedApp();
    const before = (await readDesign(id))!;
    const stream = scripted([
      { text: '', calls: [call('c1', 'set_tokens', { tokens: { 'colour-accent': '#c4621e' } })] },
      { text: 'Warmed the accent.' },
    ]);
    const outcome = await runAgentTurn(id, { message: 'make it warmer' }, () => {}, undefined, stream);
    expect(outcome.saved?.ok).toBe(true);
    const after = (await readDesign(id))!;
    expect(after.boards).toEqual(before.boards);
  });

  it('"undo that" takes back the agent\'s last change, and says so when there is none', async () => {
    const id = await savedApp();
    const before = (await readDesign(id))!;
    const stream = scripted([
      { text: '', calls: [call('c1', 'set_tokens', { tokens: { 'colour-accent': '#123456' } })] },
      { text: 'Changed the accent.' },
    ]);
    await runAgentTurn(id, { message: 'make the accent navy' }, () => {}, undefined, stream);
    expect(tokenMap(await readDesign(id))['colour-accent']).toBe('#123456');
    const undone = await undoFromChat(id, 'undo that');
    expect(undone).toEqual({ ok: true, text: expect.stringContaining('Changed: yes') });
    expect(tokenMap(await readDesign(id))['colour-accent']).toBe(tokenMap(before)['colour-accent']);
    expect((await readDesign(id))!.boards).toEqual(before.boards);
    // With no agent change left, the chat says so and nothing changes.
    expect(await undoFromChat(id, 'undo that')).toEqual({ ok: false, text: 'There is no change by the agent to undo.' });
  });

  it('only an undo request is taken by the undo handler', async () => {
    const id = await savedApp();
    expect(await undoFromChat(id, 'make it warmer')).toBeNull();
    expect(await undoStep(id, 'agent', 'nothing-to-undo')).toMatchObject({ ok: false });
  });
});
