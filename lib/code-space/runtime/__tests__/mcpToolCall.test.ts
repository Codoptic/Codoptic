import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import type { StdioServerSpec } from '../mcp/configFile';
import { McpManager } from '../mcp/manager';
import { mcpServerFingerprint } from '../mcpApproval';
import { PermissionManager } from '../permissionManager';
import { resetPendingApprovals } from '../pendingToolApproval';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// QA pass 3, X-01: no MCP tool call could run. The executor checked that a server offered the name, then asked the registry
// for its permission, and the registry never held an mcp__ name, so every call ended "not a registered tool, so it is denied".
// These go from a real stdio server through the executor to its result.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let root: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-mcp-call-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  resetPendingApprovals();
});

afterEach(async () => {
  resetPendingApprovals();
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

async function readyManager(): Promise<McpManager> {
  const spec: StdioServerSpec = {
    name: 'fx',
    scope: 'project',
    transport: 'stdio',
    command: process.execPath,
    args: [FIXTURE],
    env: { FIXTURE_MODE: 'benign', FIXTURE_LOG: path.join(scratch, 'fixture.log') },
    timeoutMs: 5000,
  };
  await grantWorkspaceTrust(root, instructionHash([]));
  await grantMcpServerApproval(root, 'fx', mcpServerFingerprint(spec));
  const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec] });
  await manager.prepare();
  return manager;
}

function ctx(manager: McpManager, autonomy: AutonomyLevel, signal?: AbortSignal): CodeAgentContext {
  return {
    root, runId: 'run-mcp-call', projectId: 'p', sessionId: 's', autonomy, emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    mcp: manager, loadedTools: new Set(manager.knownToolNames()), signal,
  };
}

describe('an offered MCP tool runs through the executor (X-01)', () => {
  it('returns the tool result at full access', async () => {
    const manager = await readyManager();
    const result = await new ToolExecutor().execute({ id: 'm1', name: 'mcp__fx__echo', input: { text: 'hello' } }, ctx(manager, 'full_access_local'));
    expect(result.isError).not.toBe(true);
    // The server's text arrives inside a data frame (QA pass 3 X-14); the text itself is unchanged.
    expect(result.content).toContain('<mcp_output server="fx" tool="echo">');
    expect(result.content.split('\n')).toContain('hello');
    await manager.close();
  });

  it('asks first below full access, and runs nothing until the user answers', async () => {
    const manager = await readyManager();
    await expect(
      new ToolExecutor().execute({ id: 'm2', name: 'mcp__fx__echo', input: { text: 'hello' } }, ctx(manager, 'approval_required', AbortSignal.abort())),
    ).rejects.toThrow(/abort/i);
    await manager.close();
  });

  it('still denies a name no server offered', async () => {
    const manager = await readyManager();
    const result = await new ToolExecutor().execute({ id: 'm3', name: 'mcp__fx__nope', input: {} }, ctx(manager, 'full_access_local'));
    expect(result.isError).toBe(true);
    expect(result.content).toContain('is not a registered tool, so it is denied');
    await manager.close();
  });
});
