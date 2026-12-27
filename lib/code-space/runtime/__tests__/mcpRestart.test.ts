import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StdioServerSpec } from '../mcp/configFile';
import { McpManager } from '../mcp/manager';
import { mcpServerFingerprint } from '../mcpApproval';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// QA pass 3 X-15. After a server crashed, `invoke` answered "crashed" for the rest of the run, so one crash lost the server for the whole
// task; and the restart cap (three starts in five minutes) was counted per manager, so a server that crashed on every start was started
// three more times by every new run. A crash is now recovered by the next call, inside the same cap, and the cap is kept per workspace and
// server for as long as the server process lives.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let root: string;
let log: string;

function server(mode: string): StdioServerSpec {
  return { name: 'fx', scope: 'project', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: mode, FIXTURE_LOG: log }, timeoutMs: 5000 };
}

async function spawns(): Promise<number> {
  const text = await readFile(log, 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event: string }).filter((entry) => entry.event === 'spawn').length;
}

async function manager(spec: StdioServerSpec): Promise<McpManager> {
  const created = new McpManager({ root, workspaceTrusted: true, servers: [spec] });
  await created.prepare();
  return created;
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-mcp-restart-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  log = path.join(scratch, 'fixture.log');
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  await grantWorkspaceTrust(root, instructionHash([]));
  await grantMcpServerApproval(root, 'fx', mcpServerFingerprint(server('crash-call')));
});

afterEach(async () => {
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

describe('a crash inside a run (X-15)', () => {
  it('is recovered by the next call: the server restarts and the call is answered', async () => {
    const run = await manager(server('crash-call'));
    // echo crashes this server in this mode; ping does not.
    expect(await run.invoke('mcp__fx__echo', { text: 'a' })).toMatchObject({ isError: true });
    expect(await spawns()).toBe(1);
    const next = await run.invoke('mcp__fx__ping', {});
    expect(next).toMatchObject({ isError: false });
    expect(next.text).toContain('pong');
    expect(await spawns()).toBe(2);
    await run.close();
  });

  it('does not run again the call that crashed it', async () => {
    const run = await manager(server('crash-call'));
    await run.invoke('mcp__fx__echo', { text: 'once' });
    await run.invoke('mcp__fx__ping', {});
    const text = await readFile(log, 'utf8');
    const echoes = text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event: string; name?: string }).filter((entry) => entry.event === 'call' && entry.name === 'echo');
    expect(echoes).toHaveLength(1);
    await run.close();
  });

  it('after repeated failures waits a growing pause, says when it is tried again, and then tries again', async () => {
    let clock = 1_000_000;
    const created = new McpManager({ root, workspaceTrusted: true, servers: [server('crash-call')], now: () => clock });
    await created.prepare();
    for (let attempt = 0; attempt < 8; attempt += 1) await created.invoke('mcp__fx__echo', { text: 'x' });
    const paused = await created.invoke('mcp__fx__ping', {});
    expect(paused).toMatchObject({ isError: true, code: 'mcp_server_crashed' });
    expect(paused.text).toContain('tried again at');
    expect(created.unavailableNotices().join('\n')).toContain('tried again at');
    const before = await spawns();
    clock += 11 * 60_000;
    expect(await created.invoke('mcp__fx__ping', {})).toMatchObject({ isError: false });
    expect(await spawns()).toBeGreaterThan(before);
    await created.close();
  });

  it('a run\'s failures are its own: the next run starts a server that failed in the last run', async () => {
    for (let index = 0; index < 3; index += 1) {
      const run = await manager(server('crash-init'));
      // A run lasts longer than the fixture takes to die (about 20 ms), so the crash is there to be seen when the run ends.
      await new Promise((resolve) => setTimeout(resolve, 200));
      await run.close();
    }
    expect(await spawns()).toBe(3);
    const fourth = await manager(server('crash-init'));
    expect(await spawns()).toBe(4);
    expect([...fourth.knownToolNames()]).toContain('mcp__fx__ping');
    await fourth.close();
  });

  it('reports each failure during the run through onFailure', async () => {
    const seen: string[] = [];
    const created = new McpManager({ root, workspaceTrusted: true, servers: [server('crash-call')], onFailure: (name) => seen.push(name) });
    await created.prepare();
    await created.invoke('mcp__fx__echo', { text: 'x' });
    await created.invoke('mcp__fx__ping', {});
    expect(seen).toEqual(['fx']);
    await created.close();
  });

  it('never holds back a healthy server, however many runs start it in a row', async () => {
    await grantMcpServerApproval(root, 'fx', mcpServerFingerprint(server('benign')));
    for (let index = 0; index < 7; index += 1) {
      const run = await manager(server('benign'));
      expect([...run.knownToolNames()], `run ${index + 1}`).toContain('mcp__fx__ping');
      await run.close();
    }
    expect(await spawns()).toBe(7);
  });

  it('counts per workspace: another workspace is not held by this one\'s crashes', async () => {
    for (let index = 0; index < 3; index += 1) {
      const run = await manager(server('crash-init'));
      await new Promise((resolve) => setTimeout(resolve, 200));
      await run.close();
    }
    const otherRoot = path.join(scratch, 'other');
    await mkdir(otherRoot, { recursive: true });
    await grantWorkspaceTrust(otherRoot, instructionHash([]));
    await grantMcpServerApproval(otherRoot, 'fx', mcpServerFingerprint(server('benign')));
    const other = new McpManager({ root: otherRoot, workspaceTrusted: true, servers: [server('benign')] });
    await other.prepare();
    expect([...other.knownToolNames()]).toContain('mcp__fx__ping');
    await other.close();
  });
});
