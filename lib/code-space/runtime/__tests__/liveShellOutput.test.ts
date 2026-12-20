import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// Parity audit, Claude Code row 2: run_command shows its output while it runs, tied to the tool call, and the
// saved result is unchanged (full output, exit code, the directory the shell ended in).

let tmpDir: string;
beforeEach(async () => { tmpDir = await mkdtemp(path.join(os.tmpdir(), 'live-shell-')); });
afterEach(async () => { await rm(tmpDir, { recursive: true, force: true }); });

function makeContext(events: Array<{ at: number; event: AgentSSEEvent }>): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-live',
    projectId: 'proj',
    sessionId: 'sess',
    autonomy: 'full_access_local',
    emit: (event) => { events.push({ at: Date.now(), event }); },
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

type Chunk = Extract<AgentSSEEvent, { type: 'terminal_chunk' }>;
const chunks = (events: Array<{ event: AgentSSEEvent }>) => events.map((e) => e.event).filter((e): e is Chunk => e.type === 'terminal_chunk');

describe('run_command shows output while it runs', () => {
  it('sends a line before the command ends, tagged with the tool call', async () => {
    const events: Array<{ at: number; event: AgentSSEEvent }> = [];
    const startedAt = Date.now();
    const result = await new ToolExecutor().execute({ id: 'tc-live', name: 'run_command', input: { command: 'echo first; sleep 1; echo second' } }, makeContext(events));
    const live = events.filter((e) => e.event.type === 'terminal_chunk');
    expect(live.length).toBeGreaterThan(0);
    expect(chunks(events).every((c) => c.toolCallId === 'tc-live')).toBe(true);
    const firstSeenAt = live.find((e) => (e.event as Chunk).chunk.includes('first'))?.at ?? Infinity;
    expect(firstSeenAt - startedAt).toBeLessThan(900);
    // The saved result is the whole output, and never shows the harness trailer.
    expect(result.content).toContain('first');
    expect(result.content).toContain('second');
    expect(result.content).not.toContain('CODOPTIC_CWD');
    expect(chunks(events).map((c) => c.chunk).join('')).not.toContain('CODOPTIC_CWD');
  });

  it('keeps stderr apart and a failing exit code', async () => {
    const events: Array<{ at: number; event: AgentSSEEvent }> = [];
    const result = await new ToolExecutor().execute({ id: 'tc-err', name: 'run_command', input: { command: 'echo problem 1>&2; exit 3' } }, makeContext(events));
    expect(result.isError).toBe(true);
    expect(result.content).toContain('Exit code 3');
    expect(chunks(events).some((c) => c.stream === 'stderr' && c.chunk.includes('problem'))).toBe(true);
  });

  it('still follows a cd, so the next command starts where the last one ended', async () => {
    const events: Array<{ at: number; event: AgentSSEEvent }> = [];
    const ctx = makeContext(events);
    await new ToolExecutor().execute({ id: 'mk', name: 'run_command', input: { command: 'mkdir -p sub && cd sub && echo in-sub' } }, ctx);
    expect(ctx.shellCwd).toBe(path.join(ctx.root, 'sub'));
  });
});

describe('run_command output is also stored, so a page that reattaches sees it', () => {
  it('writes the live lines to the event store, tied to the tool call, and keeps the directory trailer out', async () => {
    const events: Array<{ at: number; event: AgentSSEEvent }> = [];
    const stored: Array<{ type: string; payload: unknown }> = [];
    const ctx = makeContext(events);
    ctx.emitRuntime = async (type, payload) => { stored.push({ type, payload }); };
    await new ToolExecutor().execute({ id: 'tc-store', name: 'run_command', input: { command: 'echo alpha; echo beta 1>&2' } }, ctx);
    const output = stored.filter((item) => item.type === 'terminal.output').map((item) => item.payload as { chunk: string; stream: string; toolCallId?: string; command?: string });
    expect(output.length).toBeGreaterThan(0);
    expect(output.every((item) => item.toolCallId === 'tc-store')).toBe(true);
    const text = output.map((item) => item.chunk).join('');
    expect(text).toContain('alpha');
    expect(text).toContain('beta');
    expect(text).not.toContain('__CODOPTIC_CWD_');
    expect(output.some((item) => item.stream === 'stderr')).toBe(true);
  });

  it('a failing store write never reaches the command', async () => {
    const events: Array<{ at: number; event: AgentSSEEvent }> = [];
    const ctx = makeContext(events);
    ctx.emitRuntime = async () => { throw new Error('disk full'); };
    const result = await new ToolExecutor().execute({ id: 'tc-fail', name: 'run_command', input: { command: 'echo still-works' } }, ctx);
    expect(result.isError).toBeFalsy();
    expect(String(result.content)).toContain('still-works');
  });
});

