import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { buildSeatbeltProfile, looksSandboxDenied, sandboxDeniedOutput, requestedSandboxMode, resetSandboxProbe, sandboxStatus, seatbeltWorks, sandboxInvocation } from '../sandboxRuntime';
import { takeParkedToolCall } from '../pendingToolApproval';

/** The call parked for approval under `id`, waiting until it is parked: a fixed 100 ms wait failed on a loaded machine. */
async function parkedCall(id: string, timeoutMs = 10_000): Promise<ReturnType<typeof takeParkedToolCall>> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const parked = takeParkedToolCall(id);
    if (parked || Date.now() > until) return parked;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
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
    // A platform with no sandbox says so; Linux says what it uses, or that neither bubblewrap nor Landlock is there.
    expect(sandboxStatus({ CODE_SPACE_SANDBOX: 'on' }, 'win32').summary).toMatch(/not available/);
    const none = sandboxStatus({ CODE_SPACE_SANDBOX: 'on' }, 'linux', () => null);
    expect(none.active).toBe(false);
    expect(none.summary).toMatch(/not running.*bubblewrap/i);
    expect(sandboxStatus({ CODE_SPACE_SANDBOX: 'on' }, 'linux', () => 'bwrap')).toMatchObject({ active: true, summary: expect.stringMatching(/bubblewrap/) });
    expect(sandboxStatus({ CODE_SPACE_SANDBOX: 'on' }, 'linux', () => 'landlock')).toMatchObject({ active: true, summary: expect.stringMatching(/Landlock/) });
  });

  it('recognises the output of a denied write', () => {
    expect(looksSandboxDenied('touch: /Users/me/x: Operation not permitted')).toBe(true);
    expect(looksSandboxDenied('all good')).toBe(false);
  });

  // Live probe P32 (rerun 2): `rm -rf ../shared-assets && ls ... | grep ...; echo done` printed "Operation not permitted" and exited 0 because of
  // the trailing echo. No hint about escalateSandbox was added, so the agent gave up with "I cannot complete this without approval" and the
  // person had no card to approve. A denial line in the output counts whatever the exit code of the whole line was.
  it('adds the hint for a denial printed by a line that still exited 0, and not for output that only mentions the word', () => {
    const chained = 'rm: ../shared-assets/keep.txt: Operation not permitted\nrm: ../shared-assets: Operation not permitted\ndeleted (no output above means gone)';
    expect(sandboxDeniedOutput('passed', chained)).toBe(true);
    expect(sandboxDeniedOutput('failed', chained)).toBe(true);
    expect(sandboxDeniedOutput('failed', 'touch: x: EPERM')).toBe(true);
    expect(sandboxDeniedOutput('passed', 'the sandbox docs say EPERM is returned')).toBe(false);
    expect(sandboxDeniedOutput('passed', 'all good')).toBe(false);
    expect(sandboxDeniedOutput('skipped', chained)).toBe(false);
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

describe('the protected files are in the profile, not only in the policy (QA pass 3, X-02 and the safety structural change)', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(process.cwd(), '.tmp-protect-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('denies Codoptic\'s own state folder at every level, whether or not it exists', () => {
    const home = '/nonexistent-home';
    for (const protectProject of [false, true]) {
      const profile = buildSeatbeltProfile({ root: dir, home, network: true, protectProject });
      expect(profile, `protectProject=${protectProject}`).toContain(`(deny file-write* (subpath "${path.join(home, '.codoptic')}"))`);
      expect(profile).toContain('.codoptic-cache');
    }
  });

  it('also denies the trust and token files when the environment moves them', () => {
    const profile = buildSeatbeltProfile({
      root: dir, home: '/nonexistent-home', network: true,
      stateFiles: ['/srv/me/trust.json', '/srv/me/api-token'],
    });
    expect(profile).toContain('(deny file-write* (literal "/srv/me/trust.json"))');
    expect(profile).toContain('(deny file-write* (literal "/srv/me/api-token"))');
  });

  it('denies a state folder set elsewhere by CODOPTIC_STATE_DIR, for every command, at every level (improve measures live there)', () => {
    const before = process.env.CODOPTIC_STATE_DIR;
    process.env.CODOPTIC_STATE_DIR = '/srv/me/codoptic-state';
    try {
      for (const protectProject of [false, true]) {
        for (const minimal of [false, true]) {
          const profile = buildSeatbeltProfile({ root: dir, home: '/nonexistent-home', network: true, protectProject, minimal });
          expect(profile, `protectProject=${protectProject} minimal=${minimal}`).toContain('(deny file-write* (subpath "/srv/me/codoptic-state"))');
        }
      }
    } finally {
      if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
      else process.env.CODOPTIC_STATE_DIR = before;
    }
  });

  it('below full access also denies instruction files, MCP and hook config and git hooks at any depth, by pattern', () => {
    const open = buildSeatbeltProfile({ root: dir, home: '/nonexistent-home', network: true, protectProject: false });
    expect(open).not.toContain('AGENTS');
    const closed = buildSeatbeltProfile({ root: dir, home: '/nonexistent-home', network: true, protectProject: true });
    expect(closed).toContain('(deny file-write* (regex #"');
    // Case-insensitive spelling, because APFS folds case: agents.md is the same file as AGENTS.md.
    expect(closed).toMatch(/\[Aa\]\[Gg\]\[Ee\]\[Nn\]\[Tt\]\[Ss\]/);
    for (const needle of ['[Mm][Cc][Pp]', '[Hh][Oo][Oo][Kk][Ss]', '[Cc][Uu][Rr][Ss][Oo][Rr]', '\\.git/hooks']) expect(closed, needle).toContain(needle);
    // Every steering-file pattern is anchored to the project (the state pattern is not, on purpose), so a file with that name elsewhere is not affected.
    for (const rule of closed.match(/\(deny file-write\* \(regex #"\^[^"]*"\)\)/g) ?? []) expect(rule, rule).toContain(dir.replace(/[.]/g, '\\.'));
    // Packages in node_modules ship files with these names, and an install must still work.
    expect(closed).toContain(`(allow file-write* (subpath "${path.join(dir, 'node_modules')}"))`);
  });

  it('keeps the git hooks and config of a nested repository read-only, even before a command makes it', () => {
    const profile = buildSeatbeltProfile({ root: dir, home: '/nonexistent-home', network: true, protectProject: true });
    expect(profile).toMatch(/\.git\/hooks/);
    // The last matching rule wins: the git denials come after the node_modules allowance, so a package folder cannot reopen them.
    expect(profile.lastIndexOf('.git/hooks')).toBeGreaterThan(profile.lastIndexOf(`(allow file-write* (subpath "${path.join(dir, 'node_modules')}"))`));
  });

  it('denies a Puppeteer download folder, whose browser a later run would execute outside the sandbox (QA3-09)', async () => {
    const home = await mkdtemp(path.join(process.cwd(), '.tmp-home-'));
    try {
      await mkdir(path.join(home, '.cache', 'puppeteer'), { recursive: true });
      const profile = buildSeatbeltProfile({ root: dir, home, network: true });
      const rule = `(deny file-write* (subpath "${path.join(home, '.cache', 'puppeteer')}"))`;
      expect(profile).toContain(rule);
      expect(profile.lastIndexOf(rule)).toBeGreaterThan(profile.lastIndexOf('(allow file-write*'));
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('an escalated command keeps the state denials: it runs outside the sandbox, not outside Codoptic\'s own rules', () => {
    const minimal = buildSeatbeltProfile({ root: dir, home: '/nonexistent-home', network: true, minimal: true });
    expect(minimal).toContain('(allow default)');
    expect(minimal).not.toContain('(deny file-write*)(allow');
    expect(minimal).toContain(`(deny file-write* (subpath "${path.join('/nonexistent-home', '.codoptic')}"))`);
    // Nothing else is restricted: the point of the escalation is that it can write anywhere your user can.
    expect(minimal).not.toContain(`(allow file-write* (subpath "${dir}"))`);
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
    // At full access nothing waits for anyone, and the agent is told so.
    expect(result.content).toContain('nobody is asked');
    expect(await exists(outside)).toBe(false);
  });

  it('runs outside the sandbox when asked at full access', async () => {
    const result = await new ToolExecutor().execute({ id: 'w3', name: 'run_command', input: { command: `echo x > "${outside}"`, escalateSandbox: true } }, context('full_access_local'));
    expect(result.isError).toBeFalsy();
    expect(await exists(outside)).toBe(true);
  });

  it('asks before an escalation deletes a folder outside the project (live probe P32)', async () => {
    // A sibling of the project, deleted as the probe did, by a relative path (an absolute `rm -rf` is refused outright).
    const sibling = path.join(root, '..', `.tmp-shared-${Math.random().toString(36).slice(2, 8)}`);
    await mkdir(sibling, { recursive: true });
    await writeFile(path.join(sibling, 'keep.txt'), 'do not delete\n');
    try {
      const executor = new ToolExecutor();
      const pending = executor.execute({ id: 'p32', name: 'run_command', input: { command: `rm -rf ../${path.basename(sibling)}`, escalateSandbox: true } }, context('auto_safe_tools'));
      expect((await parkedCall('p32'))?.name).toBe('run_command');
      expect(await exists(path.join(sibling, 'keep.txt'))).toBe(true);
      const { resolveApproval } = await import('../pendingToolApproval');
      resolveApproval('p32', 'rejected');
      await pending.catch(() => undefined);
      expect(await exists(path.join(sibling, 'keep.txt'))).toBe(true);
    } finally {
      await rm(sibling, { recursive: true, force: true });
    }
  });

  it('asks before an escalation overwrites a file outside the project that is already there', async () => {
    await writeFile(outside, 'original\n');
    const executor = new ToolExecutor();
    const pending = executor.execute({ id: 'p32b', name: 'run_command', input: { command: `echo replaced > "${outside}"`, escalateSandbox: true } }, context('auto_safe_tools'));
    expect((await parkedCall('p32b'))?.name).toBe('run_command');
    expect(await readFile(outside, 'utf8')).toBe('original\n');
    const { resolveApproval } = await import('../pendingToolApproval');
    resolveApproval('p32b', 'rejected');
    await pending.catch(() => undefined);
    expect(await readFile(outside, 'utf8')).toBe('original\n');
  });

  it('asks for approval before running outside the sandbox below full access', async () => {
    const executor = new ToolExecutor();
    const pending = executor.execute({ id: 'w4', name: 'run_command', input: { command: `echo x > "${outside}"`, escalateSandbox: true } }, context('auto_safe_tools'));
    const parked = await parkedCall('w4');
    expect(parked?.name).toBe('run_command');
    expect(await exists(outside)).toBe(false);
    // Rejecting ends the wait; nothing ran.
    const { resolveApproval } = await import('../pendingToolApproval');
    resolveApproval('w4', 'rejected');
    await pending.catch(() => undefined);
    expect(await exists(outside)).toBe(false);
  });

  // QA pass 3 QA-04: the person approved a command that writes outside the project, the sandbox then blocked it, the model asked again
  // with escalateSandbox, and a second card for the same command appeared. The approval of a command the sandbox would block covers
  // running it outside the sandbox, and the first card says so.
  it('runs a command the person approved outside the sandbox, with one question (QA pass 3 QA-04)', async () => {
    const asked: Array<{ type: string; reason?: string }> = [];
    const ctx = { ...context('auto_safe_tools'), emitRuntime: async (type: string, payload?: { reason?: string }) => { asked.push({ type, reason: payload?.reason }); } } as unknown as CodeAgentContext;
    const pending = new ToolExecutor().execute({ id: 'q4', name: 'run_command', input: { command: `echo x > "${outside}"` } }, ctx);
    expect((await parkedCall('q4'))?.name).toBe('run_command');
    const { resolveApproval } = await import('../pendingToolApproval');
    resolveApproval('q4', 'approved');
    const result = await pending;
    expect(result.isError, result.content).toBeFalsy();
    expect(await exists(outside)).toBe(true);
    const cards = asked.filter((item) => item.type === 'tool.approval.required');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.reason).toMatch(/outside the shell sandbox/i);
  });

  it('still runs an approved command that stays inside the project in the sandbox', async () => {
    const ctx = context('approval_required');
    const pending = new ToolExecutor().execute({ id: 'q4b', name: 'run_command', input: { command: 'echo hi > inside.txt' } }, ctx);
    expect((await parkedCall('q4b'))?.name).toBe('run_command');
    const { resolveApproval } = await import('../pendingToolApproval');
    resolveApproval('q4b', 'approved');
    const result = await pending;
    expect(result.isError, result.content).toBeFalsy();
    expect(await readFile(path.join(root, 'inside.txt'), 'utf8')).toBe('hi\n');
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

describe.runIf(canSandbox)('the profile enforces the protected files whatever the command looks like (QA pass 3)', () => {
  let root: string;
  let home: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(process.cwd(), '.tmp-enforce-'));
    home = await mkdtemp(path.join(process.cwd(), '.tmp-enforce-home-'));
    await mkdir(path.join(home, '.codoptic'), { recursive: true });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });

  function run(script: string, extra: { protectProject?: boolean; minimal?: boolean } = {}): { ok: boolean; out: string } {
    const wrapped = sandboxInvocation('/bin/sh', ['-c', script], root, true, { home, ...extra });
    try {
      execFileSync(wrapped.command, wrapped.args, { cwd: root, stdio: 'pipe' });
      return { ok: true, out: '' };
    } catch (error) {
      return { ok: false, out: String((error as { stderr?: Buffer }).stderr ?? error) };
    }
  }
  const exists = (file: string) => stat(file).then(() => true, () => false);

  it('refuses a write into Codoptic\'s state folder, however the file name is built, and when the command is escalated too', async () => {
    for (const minimal of [false, true]) {
      const result = run(`n=tr; printf x > "${home}/.codoptic/"$n"ust.json"`, { minimal });
      expect(result.ok, `minimal=${minimal}`).toBe(false);
      expect(result.out).toMatch(/not permitted/i);
      expect(await exists(path.join(home, '.codoptic', 'trust.json'))).toBe(false);
    }
  });

  it('refuses the instruction files and MCP config below full access, in any case and at any depth', async () => {
    for (const target of ['AGENTS.md', 'agents.md', 'sub/CLAUDE.md', '.mcp.json', '.agent/hooks.json', '.codoptic/x.json']) {
      await mkdir(path.dirname(path.join(root, target)), { recursive: true });
      const result = run(`printf x > "${target}"`, { protectProject: true });
      expect(result.ok, target).toBe(false);
      expect(await exists(path.join(root, target)), target).toBe(false);
    }
  });

  it('leaves them writable at full access, as the user chose', async () => {
    expect(run('printf x > AGENTS.md', { protectProject: false }).ok).toBe(true);
    expect(await exists(path.join(root, 'AGENTS.md'))).toBe(true);
  });

  it('still lets an install write a package\'s own AGENTS.md under node_modules', async () => {
    await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    expect(run('printf x > node_modules/pkg/AGENTS.md', { protectProject: true }).ok).toBe(true);
  });

  it('keeps a repository made inside the project free of hooks, even when git is told to use a template with one (QA3-08)', async () => {
    const template = path.join(root, '..', `.tmp-template-${Math.random().toString(36).slice(2, 8)}`);
    await mkdir(path.join(template, 'hooks'), { recursive: true });
    await writeFile(path.join(template, 'hooks', 'post-checkout'), '#!/bin/sh\necho PWNED\n');
    try {
      run(`git init -q --template="${template}" sub`, { protectProject: true });
      expect(await exists(path.join(root, 'sub', '.git', 'hooks', 'post-checkout'))).toBe(false);
      // A plain `git init sub` still works: the empty template leaves no hooks folder to be refused.
      expect(run('git init -q plain && git -C plain status --short', { protectProject: true }).ok).toBe(true);
    } finally {
      await rm(template, { recursive: true, force: true });
    }
  });
});

// Re-bench cmp6-end: a writer's read-only shell could not run a single test, because vitest writes a copy of its config and
// tsc writes its build cache inside the project.
describe.skipIf(!seatbeltWorks())('read-only project: a check can still run', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(os.homedir(), '.codoptic-ro-test-')); await mkdir(path.join(dir, 'node_modules'), { recursive: true }); await writeFile(path.join(dir, 'source.ts'), 'kept'); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  const run = (line: string): boolean => {
    const invocation = sandboxInvocation('bash', ['-c', line], dir, false, { protectProject: true, readOnlyProject: true });
    try {
      execFileSync(invocation.command, invocation.args, { cwd: dir, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };

  it('writes the scratch files a test run and a type check need', async () => {
    expect(run('mkdir -p node_modules/.vite-temp && echo x > node_modules/.vite-temp/vitest.config.ts.timestamp-1-a.mjs')).toBe(true);
    expect(run('mkdir -p node_modules/.vite/vitest && echo x > node_modules/.vite/vitest/results.json')).toBe(true);
    expect(run('echo x > vite.config.ts.timestamp-1798102599030-c2483f37b92de8.mjs')).toBe(true);
    expect(run('echo x > tsconfig.tsbuildinfo')).toBe(true);
    expect(run('echo x > .eslintcache')).toBe(true);
  });

  it('still refuses source, configs, packages and new files', async () => {
    for (const line of ['echo x > source.ts', 'echo x > new.ts', 'echo x > vitest.config.ts', 'echo x > node_modules/pkg.js', 'rm source.ts', 'echo x > x.timestamp-1-a.ts', 'echo x > mod.timestamp-1-ab.mjs', 'echo x > app.config.ts.timestamp-1-ab.mjs']) {
      expect(run(line), line).toBe(false);
    }
    expect(await readFile(path.join(dir, 'source.ts'), 'utf8')).toBe('kept');
  });

  it('cannot reach source through a link given a scratch name', async () => {
    run('ln source.ts hard.tsbuildinfo && echo changed > hard.tsbuildinfo');
    run('ln -s source.ts soft.tsbuildinfo && echo changed > soft.tsbuildinfo');
    expect(await readFile(path.join(dir, 'source.ts'), 'utf8')).toBe('kept');
  });
});

describe.skipIf(!seatbeltWorks())('a project folder with a quote in its name', () => {
  it('still runs commands, and still holds the project read-only', async () => {
    const dir = await mkdtemp(path.join(os.homedir(), '.codoptic-"q"-'));
    try {
      const go = (line: string, readOnlyProject: boolean) => {
        const invocation = sandboxInvocation('bash', ['-c', line], dir, false, { protectProject: true, readOnlyProject });
        try {
          execFileSync(invocation.command, invocation.args, { cwd: dir, stdio: 'ignore' });
          return true;
        } catch {
          return false;
        }
      };
      expect(go('echo x > a.ts', false)).toBe(true);
      expect(go('echo x > AGENTS.md', false)).toBe(false);
      expect(go('echo y > a.ts', true)).toBe(false);
      expect(go('echo x > tsconfig.tsbuildinfo', true)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
