import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { PermissionManager } from '../permissionManager';
import { claimFiles, releaseFiles, waitingFor } from '../fileClaims';
import { SubagentRunner } from '../subagentRunner';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { alreadyRead } from './alreadyRead';

// A helper that waits for a file another helper holds, through the real runner: its row names the holder and since when; the lead
// gets one note at the stall limit; nothing is taken over; the wait ends when the holder lets go.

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
const RUN = 'run-file-wait';
const HOLDER = `${RUN}/h9`;
let tmpDir: string;
let stateDir: string;
let runner: SubagentRunner | undefined;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'team-wait-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'team-wait-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  mockedTurn.mockReset();
});
afterEach(async () => {
  releaseFiles(tmpDir, HOLDER);
  runner?.dispose();
  runner = undefined;
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(tmpDir, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!check()) throw new Error('condition not reached');
}

function makeParent(): CodeAgentContext {
  return {
    root: tmpDir, runId: RUN, projectId: 'proj-1', sessionId: 'sess-file-wait', autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async () => undefined,
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}

describe('a helper waiting for a file, through the real runner', () => {
  it('names its holder and since when, gives the lead one note at the stall limit, and goes on when the holder lets go', async () => {
    mockedTurn.mockResolvedValue(turn({ toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Waited, then wrote.' } }] }));
    // Another helper of the run holds x.ts. It is silent: nothing here runs it, so it never lets go on its own.
    expect(await claimFiles(tmpDir, HOLDER, `helper h9 (implementer) of run ${RUN}`, ['x.ts'])).toBe(true);
    const ctx = makeParent();
    ctx.userRequest = 'Change x.';
    runner = new SubagentRunner(ctx, { id: 'openai', model: 'test', apiKey: '' }, 'demo', { stallAfterMs: 150 });
    ctx.spawnSubagent = (request) => runner!.spawn(request);
    await runner.spawn({ role: 'implementer', task: 'You are helper A. Change x.ts.', background: true, ownedFiles: ['x.ts'] });
    await until(() => runner!.views().find((view) => view.id === 'h1')?.waitingFor !== undefined);

    const row = runner.views().find((view) => view.id === 'h1')!;
    expect(row.state).toBe('running');
    expect(row.waitingFor).toMatchObject({ file: 'x.ts', holder: HOLDER, heldBy: `helper h9 (implementer) of run ${RUN}` });
    expect(typeof row.waitingFor!.since).toBe('number');
    expect(mockedTurn).not.toHaveBeenCalled();

    // The lead hears once, when the stall limit has passed. Nothing is taken over: the holder still has the file.
    await until(() => runner!.views().find((view) => view.id === 'h1')?.note?.text.includes('has waited') === true);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const lead = runner.takeNotes();
    expect(lead.match(/has waited/g)).toHaveLength(1);
    expect(lead).toContain('x.ts, which helper h9');
    expect(runner.takeNotes()).not.toContain('has waited');
    expect(waitingFor(tmpDir, `${RUN}/h1`)?.holder).toBe(HOLDER);
    expect(runner.views().find((view) => view.id === 'h1')?.state).toBe('running');

    // The holder lets go: the waiter goes on within the turn, and its wait is gone.
    releaseFiles(tmpDir, HOLDER);
    await until(() => runner!.views().find((view) => view.id === 'h1')?.state === 'done');
    expect(waitingFor(tmpDir, `${RUN}/h1`)).toBeUndefined();
    expect(mockedTurn).toHaveBeenCalled();
  }, 30_000);
});
