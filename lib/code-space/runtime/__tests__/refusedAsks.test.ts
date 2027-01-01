import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { runTempDir } from '../runTempDir';
import { TerminalRunner } from '../terminalRunner';
import { personWrote, ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { resolveApproval, takeParkedToolCall } from '../pendingToolApproval';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// A request the person refused is not put to them again unchanged in the same run. A request that lapsed
// because nobody answered is not a refusal, and may be asked once more. A changed request may ask.

const tag = `${process.pid}-${Date.now()}`;
const project = path.join(process.cwd(), `.tmp-q8-refuse-${tag}`);
const outsideFolder = mkdtempSync(path.join(process.cwd(), '.tmp-q8-outside-'));
const outside = path.join(outsideFolder, 'refused.txt');
const other = path.join(outsideFolder, 'other.txt');
const line = `echo x > "${outside}"`;

beforeAll(() => mkdirSync(project, { recursive: true }));
afterAll(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(outsideFolder, { recursive: true, force: true });
  // Each run's own temporary folder, made when a command starts.
  for (const id of [`q8-refuse-${tag}`, `q8-lapse-${tag}`]) rmSync(runTempDir(id), { recursive: true, force: true });
});

/** Waits until the call is parked for an answer, then takes it out of the parked list (the answer still reaches it). */
async function parkedCall(id: string, timeoutMs = 10_000): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (takeParkedToolCall(id)) return true;
    if (Date.now() > until) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function context(runId: string, approvalTimeoutMs?: number): CodeAgentContext {
  return {
    root: project,
    runId,
    projectId: 'proj',
    sessionId: 'sess',
    autonomy: 'auto_safe_tools',
    emit: (_event: AgentSSEEvent) => undefined,
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    ...(approvalTimeoutMs ? { approvalTimeoutMs } : {}),
  } as CodeAgentContext;
}

describe('a refused request is not put to the person again in the same run', () => {
  it('refuses the same call at once, and asks about a changed call', async () => {
    const ctx = context(`q8-refuse-${tag}`, 2_000);
    const executor = new ToolExecutor();
    const first = executor.execute({ id: 'ref-1', name: 'run_command', input: { command: line } }, ctx);
    expect(await parkedCall('ref-1')).toBe(true);
    resolveApproval('ref-1', 'rejected');
    expect((await first).refused).toBe('rejected');

    const again = await executor.execute({ id: 'ref-2', name: 'run_command', input: { command: line } }, ctx);
    expect(again).toMatchObject({ refused: 'rejected', isError: true });
    expect(again.content).toContain('already said no');
    expect(takeParkedToolCall('ref-2')).toBeUndefined();

    // A changed call is a new act: it is put to the person.
    const changed = executor.execute({ id: 'ref-3', name: 'run_command', input: { command: `echo y > "${other}"` } }, ctx);
    expect(await parkedCall('ref-3')).toBe(true);
    resolveApproval('ref-3', 'rejected');
    expect((await changed).refused).toBe('rejected');
    expect(existsSync(outside) || existsSync(other)).toBe(false);
  }, 20_000);

  it('may be put to the person again once they have written, and their words are kept with the request', async () => {
    const ctx = context(`q8-refuse-${tag}`, 2_000);
    const executor = new ToolExecutor();
    const first = executor.execute({ id: 'mind-1', name: 'run_command', input: { command: line } }, ctx);
    expect(await parkedCall('mind-1')).toBe(true);
    resolveApproval('mind-1', 'rejected');
    await first;
    personWrote(ctx, ['Ok, do write that file.']);
    expect(ctx.personSaid).toEqual(['Ok, do write that file.']);
    const again = executor.execute({ id: 'mind-2', name: 'run_command', input: { command: line } }, ctx);
    expect(await parkedCall('mind-2')).toBe(true);
    resolveApproval('mind-2', 'rejected');
    expect((await again).content).toContain('unless they write to you');
  }, 20_000);

  it('asks again after a lapsed call, because nobody answered is not a refusal', async () => {
    const ctx = context(`q8-lapse-${tag}`, 300);
    const executor = new ToolExecutor();
    const lapsed = await executor.execute({ id: 'lap-1', name: 'run_command', input: { command: line } }, ctx);
    expect(lapsed.refused).toBe('unanswered');
    const second = executor.execute({ id: 'lap-2', name: 'run_command', input: { command: line } }, ctx);
    expect(await parkedCall('lap-2')).toBe(true);
    resolveApproval('lap-2', 'rejected');
    expect((await second).refused).toBe('rejected');
    expect(existsSync(outside)).toBe(false);
  }, 20_000);

  it('declines a question at once when nobody answered it twice, also in other words, and asks it again once the person has written', async () => {
    const ctx = context(`q8-lapse-${tag}`, 200);
    const executor = new ToolExecutor();
    const ask = (id: string, command: string) => executor.execute({ id, name: 'run_command', input: { command } }, ctx);
    expect((await ask('tw-1', 'npm install 2>&1 | tail -20')).content).toContain('nobody answered within');
    expect((await ask('tw-2', 'npm install 2>&1')).content).toContain('nobody answered within');
    const third = await ask('tw-3', 'npm install');
    expect(third).toMatchObject({ refused: 'unanswered', isError: true });
    expect(third.content).toContain('not asked about again');
    expect(takeParkedToolCall('tw-3')).toBeUndefined();
    // Another question is still asked.
    expect((await ask('tw-4', line)).content).toContain('nobody answered within');
    personWrote(ctx, ['I am back.']);
    const back = ask('tw-5', 'npm install');
    expect(await parkedCall('tw-5')).toBe(true);
    resolveApproval('tw-5', 'rejected');
    expect((await back).refused).toBe('rejected');
  }, 20_000);
});
