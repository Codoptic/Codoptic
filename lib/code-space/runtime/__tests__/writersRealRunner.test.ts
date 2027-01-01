import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { emitHelperSignal } from '../helperBoard';
import { PermissionManager } from '../permissionManager';
import { clearSteerQueue, enqueueSteer } from '../steerQueue';
import { SubagentRunner } from '../subagentRunner';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext, type LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { alreadyRead } from './alreadyRead';

// create_files handing files to writers through the real runner (the unit tests use a stand-in for it): two writers of one call
// both start, a note ends the wait, the slow one goes on, its report comes once, and the file that needs it is written after it.

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const RUN = 'run-writers-real';
let tmpDir: string;
let runner: SubagentRunner | undefined;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-writers-real-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  runner?.dispose();
  clearSteerQueue(RUN);
  await rm(tmpDir, { recursive: true, force: true });
});

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!check()) throw new Error('condition not reached');
}

function makeParent(): CodeAgentContext {
  return {
    root: tmpDir, runId: RUN, projectId: 'proj-1', sessionId: 'sess-writers-real', autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async () => undefined,
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}

describe('create_files with background writers, through the real runner', () => {
  it('returns on a note with the finished file, lets the slow one end, and gives its report once', async () => {
    let openSlow: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => { openSlow = resolve; });
    const order: string[] = [];
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const text = JSON.stringify(args[1]);
      const file = /Your part: write ([a-z]+\.txt)/.exec(text)?.[1] ?? '?';
      if (!existsSync(path.join(tmpDir, file))) {
        if (!order.includes(file)) order.push(file);
        if (file === 'slow.txt') await slow;
        return turn({ toolCalls: [{ id: `w-${file}`, name: 'create_files', input: { files: [{ path: file, content: `text of ${file}\n`, reason: 'write' }] } }] });
      }
      return turn({ toolCalls: [{ id: `d-${file}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: `Report of ${file}.` } }] });
    });
    const ctx = makeParent();
    ctx.userRequest = 'Write the texts.';
    runner = new SubagentRunner(ctx, { id: 'openai', model: 'test', apiKey: '' }, 'demo');
    ctx.spawnSubagent = (request) => runner!.spawn(request);
    const going = new ToolExecutor().execute({ id: 'cf', name: 'create_files', input: { files: [
      { path: 'quick.txt', reason: 'the quick one' }, { path: 'slow.txt', reason: 'the slow one' }, { path: 'after.txt', reason: 'needs the slow one', uses: ['slow.txt'] },
    ] } }, ctx);
    await until(() => order.includes('slow.txt') && (ctx.helpers?.views().some((view) => view.state === 'done') ?? false));
    enqueueSteer(RUN, 'How is it going?', 'steer');
    const reply = await going;
    expect(reply.isError).toBe(false);
    expect(reply.content).toContain('Report of quick.txt.');
    expect(reply.content).toMatch(/- slow\.txt: still being written by h\d/);
    expect(reply.content).toMatch(/- after\.txt: to come/);
    expect(order).not.toContain('after.txt');
    expect(ctx.helpers!.completionBlock()).toMatch(/still working/);

    openSlow();
    await until(() => existsSync(path.join(tmpDir, 'after.txt')) && ctx.helpers!.views().every((view) => view.state !== 'running') && ctx.helpers!.views().length === 3);
    const late = ctx.helpers!.completionBlock();
    expect(late).toContain('Report of slow.txt.');
    expect(late).toContain('Report of after.txt.');
    expect(late).not.toContain('Report of quick.txt.');
    expect(ctx.helpers!.completionBlock()).toBe('');
    expect(await readFile(path.join(tmpDir, 'after.txt'), 'utf8')).toBe('text of after.txt\n');
    expect([...ctx.ledger.keys()].sort()).toEqual(['after.txt', 'quick.txt', 'slow.txt']);
  }, 30_000);

  it('ends the wait when a helper asks the main agent something, and not for a finding', async () => {
    const ctx = makeParent();
    runner = new SubagentRunner(ctx, { id: 'openai', model: 'test', apiKey: '' }, 'demo');
    let ended = false;
    const wait = runner.waitForSteer(new AbortController().signal).then(() => { ended = true; });
    emitHelperSignal(RUN, { kind: 'note', helperId: 'h1', asks: false });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ended).toBe(false);
    emitHelperSignal(RUN, { kind: 'note', helperId: 'h1', asks: true });
    await wait;
    expect(ended).toBe(true);
  });
});
