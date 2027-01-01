import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { movedToJob } from '../repeatGuard';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { stopRunJobs } from '../tools/terminalTools';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// A command still running at its time limit moves to a background job instead of being killed; the job's output is
// read with job_output (which can wait for new output) and listed with job_list.

let tmpDir: string;
const runIds: string[] = [];

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'detach-'));
});

afterEach(async () => {
  for (const runId of runIds.splice(0)) stopRunJobs(runId);
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(runId: string): CodeAgentContext {
  runIds.push(runId);
  const events: AgentSSEEvent[] = [];
  return {
    root: tmpDir,
    runId,
    projectId: 'proj-detach',
    sessionId: 'sess-detach',
    autonomy: 'full_access_local',
    emit: (event) => {
      events.push(event);
    },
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
  };
}

const jobIdIn = (text: string) => /background job (job:\S+?) and/.exec(text)?.[1];

describe('a foreground command past its time limit moves to a background job', () => {
  it('returns a job id instead of killing the command, and the job finishes with its output', async () => {
    const executor = new ToolExecutor();
    const ctx = makeContext('run-detach-1');
    const started = await executor.execute({ id: 'c1', name: 'run_command', input: { command: 'sleep 1.5; echo late-line', timeoutMs: 1_000 } }, ctx);
    expect(started.content).not.toMatch(/Timed out|killed/);
    const jobId = jobIdIn(started.content);
    expect(jobId).toBeDefined();
    // The repeat guard reads the job from this text to see a command that hangs each time it is run.
    expect(movedToJob(started.content)).toBe(jobId);

    // wait returns on new output as well as on the end, so read until the job says it has finished.
    let read = await executor.execute({ id: 'j1', name: 'job_output', input: { jobId, wait: true, timeoutMs: 10_000 } }, ctx);
    for (let i = 0; i < 5 && !/finished \(/.test(read.content); i += 1) {
      read = await executor.execute({ id: `j${i + 2}`, name: 'job_output', input: { jobId, wait: true, timeoutMs: 10_000 } }, ctx);
    }
    expect(read.content).toMatch(/finished \(exit code 0\)/);
    expect(read.content).toContain('late-line');
  });
});

it('the result that moves a command to the background carries the output so far, so the first look needs no job_output', async () => {
  const ran = await new ToolExecutor().execute({ id: 'o1', name: 'run_command', input: { command: 'echo early-line; sleep 1.5; printf "late-%s\\n" line', timeoutMs: 1_000 } }, makeContext('run-detach-output'));
  expect(jobIdIn(ran.content)).toBeDefined();
  expect(ran.content).toContain('early-line');
  expect(ran.content).not.toContain('late-line');
});

describe('job_output can wait', () => {
  it('returns as soon as new output arrives, not at the timeout', async () => {
    const executor = new ToolExecutor();
    const ctx = makeContext('run-wait-1');
    const started = await executor.execute({ id: 'b1', name: 'run_command', input: { command: 'sleep 0.3; echo ready', background: true } }, ctx);
    const jobId = /(job:\S+):/.exec(started.content)?.[1];
    const t0 = Date.now();
    const read = await executor.execute({ id: 'j1', name: 'job_output', input: { jobId, wait: true, timeoutMs: 20_000 } }, ctx);
    expect(read.content).toContain('ready');
    expect(Date.now() - t0).toBeLessThan(10_000);
  });

  it('gives up at its timeout and says nothing new came', async () => {
    const executor = new ToolExecutor();
    const ctx = makeContext('run-wait-2');
    const started = await executor.execute({ id: 'b2', name: 'run_command', input: { command: 'sleep 5', background: true } }, ctx);
    const jobId = /(job:\S+):/.exec(started.content)?.[1];
    const read = await executor.execute({ id: 'j2', name: 'job_output', input: { jobId, wait: true, timeoutMs: 300 } }, ctx);
    expect(read.content).toMatch(/waited 300ms: no new output and the job is still running/);
    expect(read.content).toMatch(/Job \S+ running/);
  });
});

describe('job_list', () => {
  it('lists only the jobs of the asking run', async () => {
    const executor = new ToolExecutor();
    const mine = makeContext('run-list-mine');
    const theirs = makeContext('run-list-theirs');
    const a = await executor.execute({ id: 'a', name: 'run_command', input: { command: 'sleep 5', background: true } }, mine);
    await executor.execute({ id: 'b', name: 'run_command', input: { command: 'sleep 5', background: true } }, theirs);
    const listed = await executor.execute({ id: 'l', name: 'job_list', input: {} }, mine);
    const jobId = /(job:\S+):/.exec(a.content)?.[1];
    expect(listed.content).toContain(jobId!);
    expect(listed.content.split('\n')).toHaveLength(1);
  });
});

describe('what a command leaves running', () => {
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  it('is stopped and named, when killing $! only ended the shell around it', async () => {
    const ran = await new ToolExecutor().execute({ id: 'l1', name: 'run_command', input: { command: 'true && sh -c \'echo pid=$$; exec sleep 45\' &\nP=$!\nsleep 0.4\nkill $P\necho done' } }, makeContext('run-left-1'));
    expect(ran.content).toMatch(/Exit code 0[\s\S]*still running when the command ended, so stopped now: sleep 45/);
    expect(alive(Number(/pid=(\d+)/.exec(ran.content)![1]))).toBe(false);
  });
  it('says nothing when the command cleaned up after itself', async () => {
    const ran = await new ToolExecutor().execute({ id: 'l2', name: 'run_command', input: { command: 'sleep 45 &\nP=$!\nkill $P; wait $P 2>/dev/null; echo done' } }, makeContext('run-left-2'));
    expect(ran.content).not.toContain('still running');
  });
});
