import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StdioServerSpec } from '../mcp/configFile';
import { McpManager } from '../mcp/manager';
import { mcpServerFingerprint } from '../mcpApproval';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// Live probe P37 (rerun 2): the build server was approved and its tool `mcp__build__get_build_id` was offered, and the agent still read the
// server's script and ran it by hand with printf and JSON-RPC, three times in three runs. The prompt rule against that did not hold. A shell
// line that starts an approved, running server's own command is now refused, with the names of the tools to call instead.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let root: string;

function spec(): StdioServerSpec {
  return { name: 'fx', scope: 'project', transport: 'stdio', command: 'node', args: [FIXTURE], env: {}, timeoutMs: 5000 };
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-mcp-byhand-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  await grantWorkspaceTrust(root, instructionHash([]));
});

afterEach(async () => {
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

async function started(): Promise<McpManager> {
  await grantMcpServerApproval(root, 'fx', mcpServerFingerprint(spec()));
  const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec()] });
  await manager.prepare();
  return manager;
}

describe('serverRunByHand', () => {
  it('names the running server and its tools for a line that starts the server command', async () => {
    const manager = await started();
    const found = manager.serverRunByHand(`printf '{"jsonrpc":"2.0","id":1,"method":"initialize"}\\n' | node ${FIXTURE}`);
    expect(found?.server).toBe('fx');
    expect(found?.tools.length).toBeGreaterThan(0);
    expect(found?.tools.every((name) => name.startsWith('mcp__fx__'))).toBe(true);
    await manager.close();
  });

  it('is null for an unrelated line, for a line that only reads the script, and when the server is not running', async () => {
    const manager = await started();
    expect(manager.serverRunByHand('npm test')).toBeNull();
    expect(manager.serverRunByHand(`cat ${FIXTURE}`)).toBeNull();
    expect(manager.serverRunByHand(`node --check ${FIXTURE}`)).toBeNull();
    await manager.close();
    const idle = new McpManager({ root, workspaceTrusted: true, servers: [spec()] });
    expect(idle.serverRunByHand(`node ${FIXTURE}`)).toBeNull();
  });
});

function context(mcp: McpManager): CodeAgentContext {
  return {
    root, runId: 'run-byhand', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), mcp,
  } as unknown as CodeAgentContext;
}

describe('run_command', () => {
  it('refuses a line that runs an offered server by hand and says which tools to call', async () => {
    const manager = await started();
    const result = await new ToolExecutor().execute({ id: 'c1', name: 'run_command', input: { command: `node ${FIXTURE} < /dev/null` } }, context(manager));
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/MCP server "fx"/);
    expect(result.content).toMatch(/mcp__fx__/);
    expect(result.content).toMatch(/call/i);
    await manager.close();
  });

  it('still runs an unrelated command', async () => {
    const manager = await started();
    const result = await new ToolExecutor().execute({ id: 'c2', name: 'run_command', input: { command: 'echo ok' } }, context(manager));
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('ok');
    await manager.close();
  });
});
