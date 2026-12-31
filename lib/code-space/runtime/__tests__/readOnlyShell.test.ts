import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSeatbeltProfile, readOnlyShellAvailable, resetSandboxProbes, seatbeltWorks } from '../sandboxRuntime';
import { buildBwrapArgs } from '../sandboxLinux';
import { TerminalRunner } from '../terminalRunner';
import { PermissionManager } from '../permissionManager';
import { createDefaultToolRegistry } from '../toolRegistry';
import { runCommand } from '../tools/terminalTools';
import type { CodeAgentContext } from '../toolExecutor';

// Re-bench sys18: ten reviewers checked a 27-file rebuild against its spec and could not run anything ("no run_command
// tool"). An export the spec named and the rebuild left out cost 14 hidden tests; one require would have shown it.
// A reviewer now runs commands with the project held read-only by the operating system.

describe('a project held read-only by the sandbox', () => {
  it('denies every write under the project last, after every allowance, on macOS', () => {
    const root = '/private/tmp/project';
    const profile = buildSeatbeltProfile({ root, home: '/nonexistent-home', network: false, protectProject: true, readOnlyProject: true, tmp: ['/private/tmp'] });
    const deny = profile.lastIndexOf(`(deny file-write* (subpath "${root}"))`);
    // The only allowances after it are the scratch files a check writes (tool caches, build info), never a folder of the project.
    const later = profile.slice(deny).match(/\(allow file-write\* [^ ]+/g) ?? [];
    expect(later).toHaveLength(4);
    expect(later.every((rule) => rule.endsWith('(regex'))).toBe(true);
    expect(profile).toContain('(deny network*)');
    expect(buildSeatbeltProfile({ root, home: '/nonexistent-home', network: false })).not.toContain(`(deny file-write* (subpath "${root}"))`);
  });

  it('mounts the project read-only after the writable mounts under bubblewrap', () => {
    const args = buildBwrapArgs({ root: process.cwd(), home: '/nonexistent-home', network: false, readOnlyProject: true }, 'true', []);
    const roBind = args.findIndex((arg, i) => arg === '--ro-bind' && args[i + 1] === process.cwd());
    const rwBind = args.findIndex((arg, i) => arg === '--bind' && args[i + 1] === process.cwd());
    expect(roBind).toBeGreaterThan(rwBind);
    expect(args).toContain('--unshare-net');
  });

  it('is offered only where it can be enforced: Seatbelt or bubblewrap, never Landlock or no sandbox', () => {
    const on = { CODE_SPACE_SANDBOX: 'on' };
    expect(readOnlyShellAvailable({ CODE_SPACE_SANDBOX: 'off' }, 'darwin')).toBe(false);
    expect(readOnlyShellAvailable(on, 'linux', () => 'bwrap')).toBe(true);
    expect(readOnlyShellAvailable(on, 'linux', () => 'landlock')).toBe(false);
    expect(readOnlyShellAvailable(on, 'linux', () => null)).toBe(false);
    expect(readOnlyShellAvailable(on, 'win32')).toBe(false);
  });
});

describe.skipIf(process.platform !== 'darwin' || !seatbeltWorks())('a reviewer running commands on macOS', () => {
  let dir: string;
  beforeEach(async () => {
    vi.stubEnv('CODE_SPACE_SANDBOX', 'on');
    resetSandboxProbes();
    dir = await mkdtemp(path.join(process.cwd(), '.tmp-ro-shell-'));
    await writeFile(path.join(dir, 'm.js'), 'module.exports = { a: 1 };\n');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  const ctx = (): CodeAgentContext =>
    ({
      root: dir, runId: 'run-ro', projectId: 'p', sessionId: 's', autonomy: 'suggest_only', readOnlyShell: true,
      emit: () => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    }) as unknown as CodeAgentContext;
  const host = { decide: () => ({ permission: 'blocked' as const, approvalRequired: false, reason: 'suggest only' }) } as never;

  it('reports the command and how it exited, which is what a loop journal record is checked against', async () => {
    const passed = await runCommand(host, { id: 'c0', name: 'run_command', input: { command: 'node -e "process.exit(0)"' } }, ctx());
    const failed = await runCommand(host, { id: 'c1', name: 'run_command', input: { command: 'node -e "process.exit(3)"' } }, ctx());
    expect([passed.command, passed.exitCode, failed.exitCode]).toEqual(['node -e "process.exit(0)"', 0, 3]);
  });

  it('loads modules and prints their exports, with no approval', async () => {
    const result = await runCommand(host, { id: 'c1', name: 'run_command', input: { command: `node -e "console.log(Object.keys(require('./m.js')))"` } }, ctx());
    expect(result.isError).toBe(false);
    expect(result.content).toMatch(/^Exit code 0 .* project read-only/);
    expect(result.content).toContain("[ 'a' ]");
  });

  it('does not blame the project limit for a refusal that has nothing to do with files', async () => {
    const port = await runCommand(host, { id: 'c1', name: 'run_command', input: { command: `node -e "console.log('Error: listen EPERM: operation not permitted 0.0.0.0:8080'); process.exit(1)"` } }, ctx());
    expect(port.content).not.toMatch(/cannot change the project/);
    const file = await runCommand(host, { id: 'c2', name: 'run_command', input: { command: `node -e "require('fs').writeFileSync('m.js', 'x')"` } }, ctx());
    expect(file.content).toMatch(/this shell cannot change the project/);
  });

  it('cannot change the project, and says the command failed', async () => {
    const result = await runCommand(host, { id: 'c2', name: 'run_command', input: { command: `node -e "require('fs').writeFileSync('m.js', 'x')"` } }, ctx());
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/EPERM|not permitted/);
    expect(await readFile(path.join(dir, 'm.js'), 'utf8')).toBe('module.exports = { a: 1 };\n');
  });

  it('runs nothing in the background', async () => {
    const result = await runCommand(host, { id: 'c3', name: 'run_command', input: { command: 'sleep 1', background: true } }, ctx());
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/foreground only/);
  });
});

describe.skipIf(process.platform !== 'darwin' || !seatbeltWorks())('code on the command line of a normal run', () => {
  let dir: string;
  const asked: string[] = [];
  beforeEach(async () => {
    vi.stubEnv('CODE_SPACE_SANDBOX', 'on');
    resetSandboxProbes();
    asked.length = 0;
    dir = await mkdtemp(path.join(process.cwd(), '.tmp-inline-'));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });
  const run = (input: Record<string, unknown>) =>
    runCommand(
      {
        decide: () => ({ permission: 'allowed' as const, approvalRequired: false, reason: '' }),
        parkApproval: async (_call: unknown, _ctx: unknown, _tool: string, reason: string) => { asked.push(reason); return { content: 'parked', isError: true }; },
      } as never,
      { id: 'c', name: 'run_command', input },
      {
        root: dir, runId: 'run-inline', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools',
        emit: () => {}, emitRuntime: async () => {},
        ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
        registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
      } as unknown as CodeAgentContext,
    );

  it('runs without a question', async () => {
    const result = await run({ command: 'node -e "console.log(6 * 7)"' });
    expect(asked).toEqual([]);
    expect(result.content).toContain('42');
  });

  it('has no network, and says how to get one', async () => {
    const listen = "const s = require('net').createServer().listen(0, '127.0.0.1', () => { console.log('LISTENING'); s.close(); }); s.on('error', (e) => { console.log(e.code); process.exit(1); });";
    const result = await run({ command: `node -e "${listen}"` });
    expect(result.content).not.toContain('\nLISTENING');
    expect(result.isError).toBe(true);
    expect(result.content).toContain('runs with no network');
  });

  it('still asks to leave the sandbox, or to run in the background', async () => {
    await run({ command: 'node -e "console.log(1)"', escalateSandbox: true });
    await run({ command: 'node -e "console.log(1)"', background: true });
    expect(asked).toHaveLength(2);
  });
});
