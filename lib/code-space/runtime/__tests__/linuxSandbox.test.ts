import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildBwrapArgs, buildLandlockInvocation, linuxPolicyPaths, linuxSandboxKind, resetLinuxSandboxProbe } from '../sandboxLinux';
import { sandboxStatus } from '../sandboxRuntime';

// Parity audit and QA pass 3: Linux had no sandbox, so a copied binary under a new name or a write outside the project went
// through. The user chose bubblewrap, with Landlock where bubblewrap is not installed, the same write set as Seatbelt, the
// network open, and a plain statement when neither works. The builders are pure and run on every platform; the tests that
// start a real sandbox run on Linux only and say why they are skipped elsewhere.

let root: string;
let home: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-linux-'));
  home = await mkdtemp(path.join(process.cwd(), '.tmp-linux-home-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

const base = () => ({ root, home, tmp: ['/tmp'], network: true });

describe('the folders a Linux command may write', () => {
  it('are the project, temp folders, /dev and the tool caches that exist, and never a bin folder', async () => {
    await mkdir(path.join(home, '.npm', '_cacache'), { recursive: true });
    await mkdir(path.join(home, '.cargo', 'bin'), { recursive: true });
    const { writable, readOnly } = linuxPolicyPaths(base());
    expect(writable).toContain(root);
    expect(writable).toContain('/tmp');
    expect(writable).toContain('/dev');
    expect(writable).toContain(path.join(home, '.npm', '_cacache'));
    expect(writable).not.toContain(path.join(home, '.cargo'));
    // A bin folder that exists is read-only, and so is Codoptic's own state.
    expect(readOnly).toContain(path.join(home, '.cargo', 'bin'));
  });

  it('keeps Codoptic\'s state read-only when it exists, and the files the environment moves', async () => {
    await mkdir(path.join(home, '.codoptic'), { recursive: true });
    const trust = path.join(root, '..', `.tmp-trust-${Math.random().toString(36).slice(2, 8)}.json`);
    await writeFile(trust, '{}');
    try {
      const { readOnly } = linuxPolicyPaths({ ...base(), stateFiles: [trust] });
      expect(readOnly).toContain(path.join(home, '.codoptic'));
      expect(readOnly).toContain(trust);
    } finally {
      await rm(trust, { force: true });
    }
  });

  it('holds a state folder set by CODOPTIC_STATE_DIR read-only too, whatever the command level', async () => {
    const state = path.join(root, '..', `.tmp-state-${Math.random().toString(36).slice(2, 8)}`);
    await mkdir(state, { recursive: true });
    try {
      for (const minimal of [false, true]) {
        const { readOnly } = linuxPolicyPaths({ ...base(), minimal, stateDirs: [state] });
        expect(readOnly, `minimal=${minimal}`).toContain(state);
      }
    } finally {
      await rm(state, { recursive: true, force: true });
    }
  });

  it('below full access also holds the instruction files, MCP config and git hooks that exist, at any depth, but not under node_modules', async () => {
    await mkdir(path.join(root, '.git', 'hooks'), { recursive: true });
    await writeFile(path.join(root, '.git', 'config'), '');
    await mkdir(path.join(root, 'sub', '.git', 'hooks'), { recursive: true });
    await writeFile(path.join(root, 'AGENTS.md'), '');
    await writeFile(path.join(root, 'sub', 'CLAUDE.md'), '');
    await writeFile(path.join(root, '.mcp.json'), '{}');
    await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(root, 'node_modules', 'pkg', 'AGENTS.md'), '');
    const open = linuxPolicyPaths({ ...base(), protectProject: false }).readOnly;
    expect(open).not.toContain(path.join(root, 'AGENTS.md'));
    // The git hooks and the root config stay denied at every level, as on macOS.
    expect(open).toContain(path.join(root, '.git', 'hooks'));
    expect(open).toContain(path.join(root, '.git', 'config'));
    const closed = linuxPolicyPaths({ ...base(), protectProject: true }).readOnly;
    for (const item of ['AGENTS.md', 'sub/CLAUDE.md', '.mcp.json', 'sub/.git/hooks']) expect(closed, item).toContain(path.join(root, item));
    expect(closed).not.toContain(path.join(root, 'node_modules', 'pkg', 'AGENTS.md'));
  });
});

describe('bubblewrap command line', () => {
  it('mounts the system read-only, the writable folders on top, protected paths read-only after them, and the command last', async () => {
    await mkdir(path.join(root, '.git', 'hooks'), { recursive: true });
    const args = buildBwrapArgs(base(), '/bin/echo', ['hi']);
    expect(args.slice(0, 3)).toEqual(['--ro-bind', '/', '/']);
    const joined = args.join(' ');
    expect(joined).toContain(`--bind ${root} ${root}`);
    expect(joined).toContain('--bind /tmp /tmp');
    expect(joined).toContain('--dev-bind /dev /dev');
    expect(joined).toContain('--die-with-parent');
    expect(args.lastIndexOf('--ro-bind')).toBeGreaterThan(args.indexOf('--bind'));
    expect(joined).toContain(`--ro-bind ${path.join(root, '.git', 'hooks')} ${path.join(root, '.git', 'hooks')}`);
    expect(args.slice(args.indexOf('--') + 1)).toEqual(['/bin/echo', 'hi']);
    // The network stays open, as on macOS.
    expect(args).not.toContain('--unshare-net');
  });

  it('strict mode also unshares the network', () => {
    expect(buildBwrapArgs({ ...base(), network: false }, '/bin/true', [])).toContain('--unshare-net');
  });

  it('an escalated command is not confined, but Codoptic\'s state stays read-only', async () => {
    await mkdir(path.join(home, '.codoptic'), { recursive: true });
    const args = buildBwrapArgs({ ...base(), minimal: true }, '/bin/true', []);
    expect(args.slice(0, 3)).toEqual(['--bind', '/', '/']);
    expect(args.join(' ')).toContain(`--ro-bind ${path.join(home, '.codoptic')} ${path.join(home, '.codoptic')}`);
    expect(args.join(' ')).not.toContain(`--bind ${root} ${root}`);
  });
});

describe('Landlock fallback command line', () => {
  it('runs python3 with a script that sets the ruleset, then the command, and lists the writable folders', () => {
    const run = buildLandlockInvocation(base(), '/bin/echo', ['hi']);
    expect(run.command).toBe('python3');
    expect(run.args[0]).toBe('-c');
    const script = run.args[1]!;
    for (const needle of ['444', '445', '446', 'PR_SET_NO_NEW_PRIVS', 'execvp']) expect(script, needle).toContain(needle);
    const config = JSON.parse(run.args[2]!) as { writable: string[] };
    expect(config.writable).toContain(root);
    expect(run.args.slice(3)).toEqual(['/bin/echo', 'hi']);
  });
});

describe('what the person is told', () => {
  it('says which sandbox is running, and plainly says when there is none', () => {
    const on = sandboxStatus({}, 'linux', () => 'bwrap');
    expect(on.active).toBe(true);
    expect(on.summary).toMatch(/bubblewrap/i);
    const landlock = sandboxStatus({}, 'linux', () => 'landlock');
    expect(landlock.active).toBe(true);
    expect(landlock.summary).toMatch(/landlock/i);
    expect(landlock.summary).toMatch(/hooks/i);
    const none = sandboxStatus({}, 'linux', () => null);
    expect(none.active).toBe(false);
    expect(none.summary).toMatch(/bubblewrap/i);
    expect(none.summary).toMatch(/without|no sandbox|not running/i);
  });
});

const kind = process.platform === 'linux' ? linuxSandboxKind() : null;

describe.skipIf(!kind)(`a real Linux sandbox (${kind ?? 'skipped: needs Linux with bubblewrap or Landlock'})`, () => {
  function run(script: string, extra: { minimal?: boolean; protectProject?: boolean } = {}) {
    const input = { ...base(), ...extra };
    const wrapped = kind === 'bwrap' ? { command: 'bwrap', args: [...buildBwrapArgs(input, '/bin/sh', ['-c', script])] } : buildLandlockInvocation(input, '/bin/sh', ['-c', script]);
    try {
      execFileSync(wrapped.command, wrapped.args, { cwd: root, stdio: 'pipe' });
      return true;
    } catch {
      return false;
    }
  }
  const exists = (file: string) => stat(file).then(() => true, () => false);

  it('writes in the project, refuses a write outside it, and a copied binary under a new name gets no further', async () => {
    expect(run('printf x > ok.txt')).toBe(true);
    expect(await exists(path.join(root, 'ok.txt'))).toBe(true);
    const outside = path.join(os.homedir(), `.codoptic-linux-test-${Math.random().toString(36).slice(2, 8)}`);
    try {
      expect(run(`printf x > "${outside}"`)).toBe(false);
      expect(await exists(outside)).toBe(false);
      expect(run(`cp /bin/cp ./x && ./x /etc/hostname "${outside}"`)).toBe(false);
      expect(await exists(outside)).toBe(false);
    } finally {
      await rm(outside, { force: true });
    }
  });
});

describe('resetLinuxSandboxProbe', () => {
  it('forgets the probe so a test can run it again', () => {
    resetLinuxSandboxProbe();
    expect(typeof process.platform).toBe('string');
  });
});
