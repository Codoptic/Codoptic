import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { stopRunJobs } from '../tools/terminalTools';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// Long-horizon audit, group C (F1): a background job belongs to its run. When the run ends, its jobs are stopped
// with their whole process group, so nothing it started keeps running.

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'bg-jobs-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(events: AgentSSEEvent[], runId: string): CodeAgentContext {
  return {
    root: tmpDir,
    runId,
    projectId: 'proj-bg',
    sessionId: 'sess-bg',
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

async function exists(file: string): Promise<boolean> {
  return stat(file).then(() => true, () => false);
}

describe('background jobs end with their run (audit F1)', () => {
  it('stopping the run kills a job and the children it started before they finish', async () => {
    const executor = new ToolExecutor();
    const ctx = makeContext([], 'run-bg-stop');
    const marker = path.join(tmpDir, 'late.txt');
    await executor.execute({ id: 'b1', name: 'run_command', input: { command: `sleep 1; touch ${marker}`, background: true } }, ctx);
    expect(stopRunJobs('run-bg-stop')).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 1800));
    expect(await exists(marker)).toBe(false);
  });

  it('stops only the jobs of the named run', async () => {
    const executor = new ToolExecutor();
    await executor.execute({ id: 'b2', name: 'run_command', input: { command: 'sleep 5', background: true } }, makeContext([], 'run-other'));
    expect(stopRunJobs('run-bg-unrelated')).toBe(0);
    expect(stopRunJobs('run-other')).toBe(1);
  });
});
