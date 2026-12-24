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
    expect(later).toHaveLength(3);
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

  it('loads modules and prints their exports, with no approval', async () => {
    const result = await runCommand(host, { id: 'c1', name: 'run_command', input: { command: `node -e "console.log(Object.keys(require('./m.js')))"` } }, ctx());
    expect(result.isError).toBe(false);
    expect(result.content).toMatch(/^Exit code 0 .* project read-only/);
    expect(result.content).toContain("[ 'a' ]");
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
