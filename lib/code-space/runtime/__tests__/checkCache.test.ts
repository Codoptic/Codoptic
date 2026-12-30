import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedStateHash, checkCacheKey, lookupCheck, storeCheck, type ChangeLedger } from '../checkCache';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// A repeat of a clean check with no file changed gives the earlier result and starts no process (harness gap 4).

const CLEAN = 'Test Files  2 passed (2)\n      Tests  9 passed (9)\n';

let root: string;
let state: string;
const saved = process.env.CODOPTIC_STATE_DIR;

beforeEach(() => {
  root = mkdtempSync(path.join(process.cwd(), '.tmp-checkcache-'));
  mkdirSync(path.join(root, 'src'));
  state = mkdtempSync(path.join(os.tmpdir(), 'checkcache-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
});

afterEach(() => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(root, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

function ledgerWith(content: string): ChangeLedger {
  return new Map([['src/a.ts', { afterContent: content }]]);
}

describe('check cache keys and storage', () => {
  it('changes with the content of a changed file, and with the folder', () => {
    const before = changedStateHash(ledgerWith('a'));
    expect(changedStateHash(ledgerWith('a'))).toBe(before);
    expect(changedStateHash(ledgerWith('b'))).not.toBe(before);
    expect(checkCacheKey('npm test', '/p', before)).not.toBe(checkCacheKey('npm test', '/p/pkg', before));
  });

  it('stores only a clean, whole, passing result', () => {
    const ledger = ledgerWith('a');
    const key = checkCacheKey('npm test', root, changedStateHash(ledger));
    const base = { command: 'npm test', status: 'passed', output: CLEAN, exitCode: 0, durationMs: 10 };
    expect(storeCheck(ledger, key, { ...base, status: 'failed' }, 'art')).toBe(false);
    expect(storeCheck(ledger, key, { ...base, exitCode: 1 }, 'art')).toBe(false);
    expect(storeCheck(ledger, key, { ...base, timedOut: true }, 'art')).toBe(false);
    expect(storeCheck(ledger, key, { ...base, output: ' Tests  2 failed (9)\n' }, 'art')).toBe(false);
    expect(storeCheck(ledger, key, { ...base, output: 'No test files found, exiting with code 1\n' }, 'art')).toBe(false);
    expect(storeCheck(ledger, key, { ...base, output: 'x'.repeat(70_000) }, 'art')).toBe(false);
    expect(lookupCheck(ledger, key)).toBeUndefined();
    expect(storeCheck(ledger, key, base, 'art-1')).toBe(true);
    expect(lookupCheck(ledger, key)).toMatchObject({ artifactId: 'art-1', output: CLEAN });
  });

  it('is kept per run: another run gets no entries', () => {
    const ledger = ledgerWith('a');
    const key = checkCacheKey('npm test', root, changedStateHash(ledger));
    storeCheck(ledger, key, { command: 'npm test', status: 'passed', output: CLEAN, exitCode: 0, durationMs: 1 }, 'art');
    expect(lookupCheck(ledgerWith('a'), key)).toBeUndefined();
  });
});

function context(runStreaming: ReturnType<typeof vi.fn>): CodeAgentContext {
  return {
    root,
    runId: `run-${Math.random()}`,
    projectId: 'proj',
    sessionId: 'sess',
    autonomy: 'full_access_local',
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
    terminal: { runStreaming },
  } as unknown as CodeAgentContext;
}

function fakeTerminal(output = CLEAN) {
  return vi.fn(async (command: { command: string }) => ({ command: command.command, status: 'passed', output, durationMs: 5, exitCode: 0 }));
}

describe('run_command repeats a check only when nothing changed', () => {
  it('gives the earlier result without a second process, and runs again after an edit or with force', async () => {
    const terminal = fakeTerminal();
    const ctx = context(terminal);
    const executor = new ToolExecutor();
    const run = (id: string, input: Record<string, unknown> = { command: 'npm test' }) => executor.execute({ id, name: 'run_command', input }, ctx);

    const first = await run('t1');
    expect(first.isError).toBeFalsy();
    expect(terminal).toHaveBeenCalledTimes(1);

    const repeat = await run('t2');
    expect(terminal).toHaveBeenCalledTimes(1);
    expect(repeat.content).toContain('Not run again: no file has changed');
    expect(repeat.content).toContain('Tests  9 passed');

    const forced = await run('t3', { command: 'npm test', force: true });
    expect(terminal).toHaveBeenCalledTimes(2);
    expect(forced.content).not.toContain('Not run again');

    ctx.ledger.set('src/a.ts', { afterContent: 'export const a = 2;\n', beforeContent: 'export const a = 1;\n', existedBefore: true } as never);
    await run('t4');
    expect(terminal).toHaveBeenCalledTimes(3);
  });

  it('runs a failing check every time', async () => {
    const terminal = fakeTerminal(' Tests  1 failed (9)\n');
    const ctx = context(terminal);
    const executor = new ToolExecutor();
    await executor.execute({ id: 'f1', name: 'run_command', input: { command: 'npm test' } }, ctx);
    await executor.execute({ id: 'f2', name: 'run_command', input: { command: 'npm test' } }, ctx);
    expect(terminal).toHaveBeenCalledTimes(2);
  });
});

describe('run_command never answers a check from cache when a file may have changed', () => {
  it('runs again in a folder that is not a git repository after a file is written', async () => {
    // os.tmpdir() is outside any repository, so no snapshot sees the writes a shell command makes.
    const gitless = mkdtempSync(path.join(os.tmpdir(), 'checkcache-nogit-'));
    const kept = root;
    root = gitless;
    try {
      mkdirSync(path.join(root, 'src'));
      writeFileSync(path.join(root, 'src', 'a.ts'), 'ok\n');
      const terminal = fakeTerminal();
      const ctx = context(terminal);
      const executor = new ToolExecutor();
      await executor.execute({ id: 'g1', name: 'run_command', input: { command: 'npm test' } }, ctx);
      writeFileSync(path.join(root, 'src', 'a.ts'), 'BROKEN\n');
      const again = await executor.execute({ id: 'g2', name: 'run_command', input: { command: 'npm test' } }, ctx);
      expect(terminal).toHaveBeenCalledTimes(2);
      expect(again.content).not.toContain('Not run again');
    } finally {
      rmSync(gitless, { recursive: true, force: true });
      root = kept;
    }
  });

  it('runs again after a background command has started, since its writes are not recorded', async () => {
    const terminal = fakeTerminal();
    const ctx = context(terminal);
    const executor = new ToolExecutor();
    await executor.execute({ id: 'b1', name: 'run_command', input: { command: 'npm test' } }, ctx);
    await executor.execute({ id: 'b2', name: 'run_command', input: { command: 'sleep 0', background: true } }, ctx);
    writeFileSync(path.join(root, 'src', 'a.ts'), 'BROKEN\n');
    const again = await executor.execute({ id: 'b3', name: 'run_command', input: { command: 'npm test' } }, ctx);
    expect(again.content).not.toContain('Not run again');
    expect(terminal.mock.calls.filter(([command]) => JSON.stringify(command).includes('npm test'))).toHaveLength(2);
  });
});
