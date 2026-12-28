import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { givenName } from '../conversationList';
import type { AutonomyLevel } from '@/lib/code-space/domain';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'rename-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function makeContext(autonomy: AutonomyLevel = 'full_access_local'): CodeAgentContext {
  return {
    root: dir,
    runId: 'run-rename',
    projectId: 'proj-rename',
    sessionId: 'sess-rename',
    autonomy,
    emit: () => {},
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

function call(name: string, input: Record<string, unknown>): ToolCall {
  return { id: `${name}-1`, name, input };
}

describe('session_rename', () => {
  it('names the conversation, and refuses an empty name, a helper, or a name that is too long', async () => {
    const named = await new ToolExecutor().execute(call('session_rename', { title: 'Login work' }), makeContext());
    expect(named.isError).toBeFalsy();
    expect(named.content).toBe('Named this conversation: Login work');
    expect(await givenName('sess-rename')).toBe('Login work');

    const empty = await new ToolExecutor().execute(call('session_rename', { title: '   ' }), makeContext());
    expect(empty.isError).toBe(true);
    expect(await givenName('sess-rename')).toBe('Login work');

    const helper = await new ToolExecutor().execute(call('session_rename', { title: 'Helper name' }), { ...makeContext(), isSubagent: true });
    expect(helper.isError).toBe(true);
    expect(helper.content).toMatch(/helper/i);
    expect(await givenName('sess-rename')).toBe('Login work');

    const tooLong = await new ToolExecutor().execute(call('session_rename', { title: 'x'.repeat(201) }), makeContext());
    expect(tooLong.isError).toBe(true);
    expect(await givenName('sess-rename')).toBe('Login work');
  });
});
