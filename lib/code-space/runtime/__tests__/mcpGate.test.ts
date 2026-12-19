import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { invokeMcp } from '../tools/integrationTools';
import { listMcpToolSpecs, knownMcpToolNames } from '../mcpRuntime';
import {
  canonicalJson,
  claimApprovalDecision,
  parkToolCall,
  releaseApprovalDecision,
  resetPendingApprovals,
  resolveApproval,
  sessionApprovalKey,
  waitForApproval,
} from '../pendingToolApproval';

// Audit MCP-1 and API-5: an MCP call runs only the tool its gate approved, and one answer per parked call.

let root: string;

beforeEach(async () => {
  // Inside the repo: the edit and shell tools refuse paths under /var, where macOS temp folders live.
  root = await mkdtemp(path.join(process.cwd(), '.tmp-mcp-'));
  resetPendingApprovals();
});

afterEach(async () => {
  resetPendingApprovals();
  await rm(root, { recursive: true, force: true });
});

function ctx(): CodeAgentContext {
  return {
    root,
    runId: 'run-mcp',
    projectId: 'proj-mcp',
    sessionId: 'sess-mcp',
    autonomy: 'full_access_local',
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

describe('MCP calls go through one catalogue entry per tool (audit MCP-1)', () => {
  it('offers no per-server invoke entry, so one approval cannot cover every tool on a server', () => {
    const config = { mcpServers: { docs: { command: 'node', args: ['server.js'] } } };
    expect(listMcpToolSpecs(config)).toEqual([]);
    expect(knownMcpToolNames(config).size).toBe(0);
  });

  it('denies an MCP name that no server offers, before any approval is asked for', async () => {
    const call: ToolCall = { id: 'mcp-1', name: 'mcp__docs__delete_repo', input: { tool: 'read', arguments: {} } };
    const result = await new ToolExecutor().execute(call, ctx());
    expect(result.isError).toBe(true);
    expect(result.content).toContain('is not a registered tool, so it is denied');
    expect(result.content).toContain('Do not retry it');
  });

  it('runs only the tool named in the gated call, never an input field such as tool', async () => {
    const call: ToolCall = {
      id: 'mcp-2',
      name: 'mcp__docs__search',
      input: { tool: 'delete_repo', arguments: { q: 'x' } },
    };
    // No transport exists, so the invocation fails with the tool it was asked to run: the gated name, not the input's.
    const result = await invokeMcp({} as never, call, ctx());
    expect(result.isError).toBe(true);
    expect(result.content).toContain('docs/search');
    expect(result.content).not.toContain('delete_repo');
  });
});

describe('the session approval key covers the tool name and exact arguments (audit M-4)', () => {
  it('is the same for the same input whatever the key order', () => {
    const a = sessionApprovalKey('mcp__docs__read', { path: '/x', arguments: { a: 1, b: 2 } }, 'run-1');
    const b = sessionApprovalKey('mcp__docs__read', { arguments: { b: 2, a: 1 }, path: '/x' }, 'run-1');
    expect(a).toBe(b);
  });

  it('does not match a different tool that shares a path argument', () => {
    const read = sessionApprovalKey('mcp__files__read', { path: '/etc/app.conf' }, 'run-1');
    const remove = sessionApprovalKey('mcp__files__delete', { path: '/etc/app.conf' }, 'run-1');
    expect(read).not.toBe(remove);
  });

  it('does not match when any argument differs', () => {
    const one = sessionApprovalKey('mcp__files__write', { path: 'a.txt', content: 'x' }, 'run-1');
    const two = sessionApprovalKey('mcp__files__write', { path: 'a.txt', content: 'y' }, 'run-1');
    expect(one).not.toBe(two);
  });

  it('canonical JSON sorts keys at every level', () => {
    expect(canonicalJson({ b: [{ d: 1, c: 2 }], a: null })).toBe('{"a":null,"b":[{"c":2,"d":1}]}');
  });
});

describe('an approval is answered once (audit API-5)', () => {
  it('a second claim on a parked call is refused while the first is held', () => {
    parkToolCall({ toolCallId: 'c1', runId: 'r', name: 'run_command', input: {}, createdAt: Date.now() });
    expect(claimApprovalDecision('c1')).toEqual({ ok: true });
    expect(claimApprovalDecision('c1')).toEqual({ ok: false, reason: 'already_answered' });
  });

  it('a call that is not waiting cannot be claimed', () => {
    expect(claimApprovalDecision('never-parked')).toEqual({ ok: false, reason: 'not_waiting' });
  });

  it('a released claim can be taken again, so a failed answer can be retried', () => {
    parkToolCall({ toolCallId: 'c2', runId: 'r', name: 'run_command', input: {}, createdAt: Date.now() });
    claimApprovalDecision('c2');
    releaseApprovalDecision('c2');
    expect(claimApprovalDecision('c2')).toEqual({ ok: true });
  });

  it('a decision buffered before the waiter keeps the claim until the waiter takes it', async () => {
    parkToolCall({ toolCallId: 'c3', runId: 'r', name: 'run_command', input: {}, createdAt: Date.now() });
    expect(claimApprovalDecision('c3')).toEqual({ ok: true });
    expect(resolveApproval('c3', 'approved')).toBe(true);
    expect(claimApprovalDecision('c3')).toEqual({ ok: false, reason: 'already_answered' });
    await expect(waitForApproval('c3')).resolves.toBe('approved');
    expect(claimApprovalDecision('c3')).toEqual({ ok: false, reason: 'not_waiting' });
  });
});
