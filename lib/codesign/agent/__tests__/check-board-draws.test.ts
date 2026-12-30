/**
 * check_board during an agent turn (and so during a repair) must draw the board and give the real answer. It may not say the
 * box checks were skipped, because the board was never drawn in the agent's own port.
 */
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
import type { AgentEvent, TurnStream } from '../loop';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-checkboard-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

/** A model that calls check_board once, then answers. Returns the tool result it was given. */
function checkOnce(boardId: string): { stream: TurnStream; toolResult: () => string | undefined } {
  let step = 0;
  let seen: ChatMessage[] = [];
  const stream: TurnStream = async function* (messages) {
    seen = messages;
    step += 1;
    const calls: ToolCall[] = step === 1 ? [{ id: 'c1', name: 'check_board', input: { board: boardId } }] : [];
    const turn: AssistantTurn = { text: calls.length ? '' : 'Checked.', toolCalls: calls, stopReason: calls.length ? 'tool_use' : 'end_turn' };
    yield { type: 'final', turn } as ChatWithToolsStreamEvent;
  };
  const toolResult = () => {
    for (const m of seen) for (const r of m.toolResults ?? []) if (r.toolCallId === 'c1') return r.content;
    return undefined;
  };
  return { stream, toolResult };
}

describe('check_board in an agent turn', () => {
  it('draws the board and gives the real answer, not "the box checks were skipped"', async () => {
    const sample = buildSample(app);
    const made = await createDesign({ title: 'Check board' });
    const saved = await applyChange(made.id, { base: made.revision, by: 'person', ops: [...sample.design.pages.map((page) => ({ op: 'page.put', page })), ...sample.design.boards.map((board) => ({ op: 'board.add', board }))] as DesignOp[], label: 'Add', requestId: `cb-${made.id}` });
    expect(saved.ok).toBe(true);
    const design = await readDesign(made.id);
    const boardId = design!.boards[0]!.id;
    const { stream, toolResult } = checkOnce(boardId);
    const events: AgentEvent[] = [];
    await runAgentTurn(made.id, { message: 'Check the first screen' }, (e) => events.push(e), undefined, stream);
    const result = toolResult();
    expect(result, 'check_board answered').toBeDefined();
    expect(result).not.toContain('skipped');
    expect(result).toMatch(/No faults on|fault|advice/);
  }, 120_000);
});
