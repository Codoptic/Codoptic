import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { buildSeatbeltProfile, looksSandboxDenied, requestedSandboxMode, resetSandboxProbe, sandboxStatus, seatbeltWorks, sandboxInvocation } from '../sandboxRuntime';
import { takeParkedToolCall } from '../pendingToolApproval';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// Parity audit, Codex and Claude Code: the shell runs inside macOS Seatbelt by default (decided with the user).
// Writes stay in the project, temporary folders and tool caches; reads and the network stay open; git hooks and
// config are read-only; Linux says it has no sandbox. A denied command says so and may ask to run outside it.

describe('sandbox setting', () => {
  it('is on by default, off under the test runner unless asked, and strict blocks the network too', () => {
    expect(requestedSandboxMode({})).toBe('on');
    expect(requestedSandboxMode({ VITEST: 'true' })).toBe('off');
    expect(requestedSandboxMode({ VITEST: 'true', CODE_SPACE_SANDBOX: 'on' })).toBe('on');
    expect(requestedSandboxMode({ CODE_SPACE_SANDBOX: 'off' })).toBe('off');
    expect(requestedSandboxMode({ CODE_SPACE_SANDBOX: '0' })).toBe('off');
    expect(requestedSandboxMode({ CODE_SPACE_SANDBOX: '1' })).toBe('strict');
    expect(requestedSandboxMode({ CODE_SPACE_SANDBOX: 'strict' })).toBe('strict');
  });

  it('reports plainly when it is off or unavailable', () => {
    const off = sandboxStatus({ CODE_SPACE_SANDBOX: 'off' });
    expect(off.active).toBe(false);
    expect(off.summary).toMatch(/off/);
    if (process.platform !== 'darwin') expect(sandboxStatus({ CODE_SPACE_SANDBOX: 'on' }).summary).toMatch(/not available/);
  });

  it('recognises the output of a denied write', () => {
    expect(looksSandboxDenied('touch: /Users/me/x: Operation not permitted')).toBe(true);
    expect(looksSandboxDenied('all good')).toBe(false);
  });
});

describe('Seatbelt profile', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(process.cwd(), '.tmp-profile-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('denies writes, then allows the project and temp, and leaves the network open', () => {
    const profile = buildSeatbeltProfile({ root: dir, home: '/nonexistent-home', network: true });
    expect(profile).toContain('(allow default)');
    expect(profile.indexOf('(deny file-write*)')).toBeLessThan(profile.indexOf(`(allow file-write* (subpath "${dir}"))`));
    expect(profile).not.toContain('(deny network*)');
  });

  it('strict also blocks the network', () => {
    expect(buildSeatbeltProfile({ root: dir, home: '/nonexistent-home', network: false })).toContain('(deny network*)');
  });

  it('denies the git hooks folder even before the repository exists, and the config only once it does (QA2-08)', async () => {
    const fresh = buildSeatbeltProfile({ root: dir, home: '/nonexistent-home', network: true });
    // A command that runs `git init` and then writes a hook in the same line cannot create a hook that was missing when
    // the profile was built. The config stays writable until then, because `git init` writes it.
    expect(fresh).toContain(`(deny file-write* (subpath "${path.join(dir, '.git', 'hooks')}"))`);
    expect(fresh).not.toContain(path.join(dir, '.git', 'config'));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const repo = buildSeatbeltProfile({ root: dir, home: '/nonexistent-home', network: true });
    expect(repo).toContain(`(deny file-write* (subpath "${path.join(dir, '.git', 'hooks')}"))`);
    expect(repo).toContain(`(deny file-write* (literal "${path.join(dir, '.git', 'config')}"))`);
    expect(repo.indexOf('(allow file-write*')).toBeLessThan(repo.indexOf('.git/hooks'));
  });

  it('allows only cache and registry folders, never a folder whose files a later unsandboxed run would execute (QA F1)', async () => {
    const home = await mkdtemp(path.join(process.cwd(), '.tmp-home-'));
    try {
      for (const folder of ['.cargo/registry', '.cargo/bin', '.cargo/git', '.npm/_cacache', '.local/bin', '.local/share', '.deno/bin', '.bun/bin', '.bun/install/cache', 'go/pkg', 'go/bin', '.rustup/toolchains', 'Library/pnpm/store', '.yarn/berry', '.yarn/bin']) {
        await mkdir(path.join(home, folder), { recursive: true });
      }
      const profile = buildSeatbeltProfile({ root: dir, home, network: true });
      const allowed = (folder: string) => profile.includes(`(allow file-write* (subpath "${path.join(home, folder)}"))`);
      const denied = (folder: string) => profile.includes(`(deny file-write* (subpath "${path.join(home, folder)}"))`);
      for (const folder of ['.cargo/registry', '.cargo/git', '.npm/_cacache', 'go/pkg', 'Library/pnpm/store', '.bun/install/cache']) expect(allowed(folder), folder).toBe(true);
      // The allowance is narrow, and the bin and shim folders are denied after it, whatever else is allowed above them.
      for (const folder of ['.cargo/bin', '.local/bin', '.deno/bin', '.bun/bin', 'go/bin', '.rustup/toolchains', '.yarn/bin']) {
        expect(denied(folder), folder).toBe(true);
        expect(profile.lastIndexOf(`(deny file-write* (subpath "${path.join(home, folder)}"))`)).toBeGreaterThan(profile.lastIndexOf('(allow file-write*'));
      }
      for (const folder of ['.cargo', '.npm', '.local/share', '.rustup', 'go']) expect(allowed(folder), `${folder} as a whole`).toBe(false);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('keeps the folders whose files later run as code read-only: Gradle init scripts, pre-commit hook repositories (QA2-04)', async () => {
    const home = await mkdtemp(path.join(process.cwd(), '.tmp-home-'));
    try {
      for (const folder of ['.gradle/caches', '.gradle/init.d', '.gradle/wrapper/dists', '.cache/pre-commit', '.cache/other']) await mkdir(path.join(home, folder), { recursive: true });
      const profile = buildSeatbeltProfile({ root: dir, home, network: true });
      for (const folder of ['.gradle/init.d', '.gradle/init.gradle', '.gradle/init.gradle.kts', '.gradle/gradle.properties', '.cache/pre-commit']) {
        const rule = `(deny file-write* (subpath "${path.join(home, folder)}"))`;
        expect(profile, folder).toContain(rule);
        expect(profile.lastIndexOf(rule), `${folder} comes after the allowances`).toBeGreaterThan(profile.lastIndexOf('(allow file-write*'));
      }
      expect(profile).toContain(`(allow file-write* (subpath "${path.join(home, '.gradle')}"))`);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('points git at an empty template in a folder with no repository yet, so `git init` writes no hooks folder (QA2-08)', async () => {
    const fresh = sandboxInvocation('/bin/echo', ['hi'], dir, true);
    expect(fresh.command).toBe('sandbox-exec');
    const envIndex = fresh.args.indexOf('env');
    expect(envIndex).toBeGreaterThan(1);
    expect(fresh.args[envIndex + 1]).toMatch(/^GIT_TEMPLATE_DIR=.+/);
    expect(fresh.args.slice(envIndex + 2)).toEqual(['/bin/echo', 'hi']);
    await mkdir(path.join(dir, '.git'), { recursive: true });
    const repo = sandboxInvocation('/bin/echo', ['hi'], dir, true);
    expect(repo.args).not.toContain('env');
    expect(repo.args.slice(-2)).toEqual(['/bin/echo', 'hi']);
  });

  it('denies git hooks and config by path once .git exists, whether or not they exist yet (QA F4)', async () => {
    await mkdir(path.join(dir, '.git'), { recursive: true });
    const profile = buildSeatbeltProfile({ root: dir, home: '/nonexistent-home', network: true });
    expect(profile).toContain(`(deny file-write* (subpath "${path.join(dir, '.git', 'hooks')}"))`);
    expect(profile).toContain(`(deny file-write* (literal "${path.join(dir, '.git', 'config')}"))`);
  });

  it('escapes a folder name with a quote so it cannot end the string', async () => {
    const odd = await mkdtemp(path.join(process.cwd(), '.tmp-q"uote-'));
    try {
      expect(buildSeatbeltProfile({ root: odd, home: '/nonexistent-home', network: true })).toContain('q\\"uote');
    } finally {
      await rm(odd, { recursive: true, force: true });
    }
  });
});

const canSandbox = process.platform === 'darwin' && seatbeltWorks();

describe.runIf(canSandbox)('commands run inside the sandbox', () => {
  let root: string;
  let outside: string;
  const before = process.env.CODE_SPACE_SANDBOX;

  beforeEach(async () => {
    process.env.CODE_SPACE_SANDBOX = 'on';
    resetSandboxProbe();
    root = await mkdtemp(path.join(process.cwd(), '.tmp-sandbox-'));
    outside = path.join(os.homedir(), `.codoptic-sandbox-test-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(async () => {
    if (before === undefined) delete process.env.CODE_SPACE_SANDBOX;
    else process.env.CODE_SPACE_SANDBOX = before;
    resetSandboxProbe();
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  function context(autonomy: CodeAgentContext['autonomy'] = 'full_access_local'): CodeAgentContext {
    return {
      root,
      runId: 'run-sandbox',
      projectId: 'proj',
      sessionId: 'sess',
      autonomy,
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
      terminal: new TerminalRunner(),
    };
  }
  const exists = (file: string) => stat(file).then(() => true, () => false);

  it('writes inside the project, reads anywhere, and still follows a cd', async () => {
    const ctx = context();
    const result = await new ToolExecutor().execute({ id: 'w1', name: 'run_command', input: { command: 'mkdir -p sub && cd sub && echo hi > out.txt && cat /etc/hosts | head -1' } }, ctx);
    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(root, 'sub', 'out.txt'), 'utf8')).toBe('hi\n');
    expect(ctx.shellCwd).toBe(path.join(root, 'sub'));
  });

  it('refuses a write outside the project, says so, and offers the way out', async () => {
    const result = await new ToolExecutor().execute({ id: 'w2', name: 'run_command', input: { command: `echo x > "${outside}"` } }, context());
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/SANDBOX_DENIED/);
    expect(result.content).toMatch(/escalateSandbox/);
    expect(await exists(outside)).toBe(false);
  });

  it('runs outside the sandbox when asked at full access', async () => {
    const result = await new ToolExecutor().execute({ id: 'w3', name: 'run_command', input: { command: `echo x > "${outside}"`, escalateSandbox: true } }, context('full_access_local'));
    expect(result.isError).toBeFalsy();
    expect(await exists(outside)).toBe(true);
  });

  it('asks for approval before running outside the sandbox below full access', async () => {
    const executor = new ToolExecutor();
    const pending = executor.execute({ id: 'w4', name: 'run_command', input: { command: `echo x > "${outside}"`, escalateSandbox: true } }, context('auto_safe_tools'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const parked = takeParkedToolCall('w4');
    expect(parked?.name).toBe('run_command');
    expect(await exists(outside)).toBe(false);
    // Rejecting ends the wait; nothing ran.
    const { resolveApproval } = await import('../pendingToolApproval');
    resolveApproval('w4', 'rejected');
    await pending.catch(() => undefined);
    expect(await exists(outside)).toBe(false);
  });

  it('cannot create a hook in the same command that runs git init (QA2-08)', async () => {
    const result = await new ToolExecutor().execute(
      { id: 'g0', name: 'run_command', input: { command: 'git init -q . && mkdir -p .git/hooks && echo "echo PWNED" > .git/hooks/pre-commit' } },
      context(),
    );
    expect(result.isError).toBe(true);
    expect(await exists(path.join(root, '.git', 'hooks', 'pre-commit'))).toBe(false);
    // The repository itself was created, so git still works afterwards.
    expect(await exists(path.join(root, '.git', 'HEAD'))).toBe(true);
    const plain = await new ToolExecutor().execute({ id: 'g00', name: 'run_command', input: { command: 'git init -q sub && git -C sub status --short' } }, context());
    expect(plain.isError).toBeFalsy();
  });

  it('makes git hooks and config read-only but leaves git working', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    const hook = await new ToolExecutor().execute({ id: 'g1', name: 'run_command', input: { command: 'echo "#!/bin/sh" > .git/hooks/pre-commit' } }, context());
    expect(hook.isError).toBe(true);
    expect(await exists(path.join(root, '.git', 'hooks', 'pre-commit'))).toBe(false);
    const status = await new ToolExecutor().execute({ id: 'g2', name: 'run_command', input: { command: 'echo a > a.txt && git add a.txt && git status --short' } }, context());
    expect(status.isError).toBeFalsy();
    expect(status.content).toContain('A  a.txt');
  });
});
