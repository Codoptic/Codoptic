import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import { buildSample } from '../../samples/build';
import { app } from '../../samples/app';
import { applyChange, createDesign, readDesign } from '../../store';
import type { DesignOp } from '../../types';
import { runAgentTurn } from '../run';
import type { TurnStream } from '../loop';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-brief-facts-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const call = (id: string, name: string, input: Record<string, unknown>): ToolCall => ({ id, name, input });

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

async function savedDesign() {
  const sample = buildSample(app);
  const made = await createDesign({ title: 'Brightwell' });
  const saved = await applyChange(made.id, { base: made.revision, by: 'person', ops: [...sample.design.pages.map((page) => ({ op: 'page.put', page })), ...sample.design.boards.map((board) => ({ op: 'board.add', board }))] as DesignOp[], label: 'Add the screens', requestId: `add-${made.id}` });
  if (!saved.ok) throw new Error('setup failed');
  const design = await readDesign(made.id);
  if (!design) throw new Error('setup failed');
  return design;
}

describe('a brief fact that no board holds gets one repair pass', () => {
  it('sends the missing fact back to the model, and names it in the reply if it stays off the boards', async () => {
    const design = await savedDesign();
    // The model changes the accent and does not place the $2.4m; the repair pass gets one more step, and it also says nothing.
    const { stream, seen } = scripted([
      { text: '', calls: [call('c1', 'set_tokens', { tokens: { 'colour-accent': '#aa3311' } })] },
      { text: 'Made the accent warmer.' },
      { text: 'Could not place it.' },
    ]);
    const outcome = await runAgentTurn(design.id, { message: 'Make the accent warmer. We raised $2.4m.' }, () => {}, undefined, stream);
    const repairTurn = seen[seen.length - 1] ?? [];
    expect(repairTurn.some((m) => m.role === 'user' && String(m.content).includes('$2.4m'))).toBe(true);
    expect(outcome.text).toContain('Not on a board yet: $2.4m');
  });

  it('does not repair or name anything when every brief fact is on a board', async () => {
    const design = await savedDesign();
    const { stream, seen } = scripted([
      { text: '', calls: [call('c1', 'set_tokens', { tokens: { 'colour-accent': '#aa3312' } })] },
      { text: 'Made the accent warmer.' },
    ]);
    const outcome = await runAgentTurn(design.id, { message: 'Make the accent warmer.' }, () => {}, undefined, stream);
    expect(seen.length).toBe(2);
    expect(outcome.text).not.toContain('Not on a board yet');
  });
});

describe('the repair pass and the reply', () => {
  it('gives the model the person\'s sentence, keeps the first reply', async () => {
    const design = await savedDesign();
    const { stream, seen } = scripted([
      { text: '', calls: [call('c1', 'set_tokens', { tokens: { 'colour-accent': '#aa3313' } })] },
      { text: 'Made the accent warmer.' },
      { text: 'I removed every claim.' },
    ]);
    await runAgentTurn(design.id, { message: 'Make the accent warmer. We raised $2.4m from two funds.' }, () => {}, undefined, stream).then((outcome) => {
      expect(outcome.text).toContain('Made the accent warmer.');
      expect(outcome.text).not.toContain('I removed every claim');
    });
    const repair = String((seen.at(-1) ?? []).findLast((m) => m.role === 'user')?.content);
    expect(repair).toContain('"We raised $2.4m from two funds."');
  });

  it('repairs a turn that ran out of steps, and does not lose it when the repair fails', async () => {
    const design = await savedDesign();
    let calls = 0;
    const seen: string[] = [];
    const stream: TurnStream = async function* (messages) {
      const asked = String(messages.findLast((m) => m.role === 'user')?.content ?? '');
      seen.push(asked);
      if (asked.includes('no board holds them yet')) throw new Error('503');
      calls += 1;
      const turn: AssistantTurn = { text: '', toolCalls: [call(`c${calls}`, 'set_tokens', { tokens: { 'colour-accent': `#aa33${(calls % 90) + 10}` } })], stopReason: 'tool_use' };
      yield { type: 'final', turn } as ChatWithToolsStreamEvent;
    };
    const outcome = await runAgentTurn(design.id, { message: 'Make the accent warmer. We raised $2.4m.' }, () => {}, undefined, stream);
    expect(seen.some((asked) => asked.includes('"We raised $2.4m."'))).toBe(true);
    expect(outcome.reason).toBe('answered');
    expect(outcome.saved?.ok).toBe(true);
    expect(outcome.text).toContain('Not on a board yet: $2.4m');
  });
});
