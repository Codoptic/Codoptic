// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGoal, loadGoal, updateGoal } from '../goalStore';
import { failureFromLeftOut, stoppedBySandbox } from '../mission/checkCopy';
import { Mission } from '../mission/mission';
import { makeNeededCaches } from '../sandboxPaths';
import { readOnlyShellAvailable, resetSandboxProbes, wrapSandboxedCommand } from '../sandboxRuntime';
import { ownCopyOf } from '../stateFolders';

/**
 * Two faults the four-hour run of 2 January 2027 showed: with no npm cache folder yet every install failed in the sandbox, and a goal's
 * check beside the work could not write in its own copy, so a build never passed there.
 */
const real = readOnlyShellAvailable({ ...process.env, CODE_SPACE_SANDBOX: 'on' });
const NAMES = ['HOME', 'CODOPTIC_STATE_DIR', 'CODE_SPACE_SANDBOX'] as const;
const saved = NAMES.map((name) => process.env[name]);
let base: string;
let home: string;
let root: string;

beforeEach(() => {
  // Not under the temporary folder: the sandbox opens all of that, so nothing would be refused there.
  base = mkdtempSync(path.join(process.cwd(), '.tmp-caches-'));
  home = path.join(base, 'home');
  root = path.join(base, 'project');
  mkdirSync(home);
  mkdirSync(root);
  process.env.HOME = home;
  process.env.CODOPTIC_STATE_DIR = path.join(base, 'state');
  process.env.CODE_SPACE_SANDBOX = 'on';
  resetSandboxProbes();
});
afterEach(() => {
  NAMES.forEach((name, i) => (saved[i] === undefined ? delete process.env[name] : (process.env[name] = saved[i])));
  resetSandboxProbes();
  rmSync(base, { recursive: true, force: true });
});

const inSandbox = (command: string, args: string[], cwd = root) => {
  const launch = wrapSandboxedCommand(command, args, cwd);
  return spawnSync(launch.command, launch.args, { cwd, env: { ...process.env, TMPDIR: cwd }, encoding: 'utf8' });
};

describe('the caches a command needs are there before the sandbox closes', () => {
  it('makes npm\'s always, and another tool\'s only when it is used', () => {
    makeNeededCaches(home, root, 'npm test');
    expect(readdirSync(home)).toEqual(['.npm']);
    makeNeededCaches(home, root, 'sh -lc cargo test');
    writeFileSync(path.join(root, 'go.mod'), 'module m\n');
    makeNeededCaches(home, root, 'make');
    expect(existsSync(path.join(home, '.cargo', 'registry'))).toBe(true);
    expect(existsSync(path.join(home, 'go', 'pkg'))).toBe(true);
    expect(existsSync(path.join(home, '.m2'))).toBe(false);
  });

  it('goes on when the home folder cannot be written', () => {
    const file = path.join(base, 'not-a-folder');
    writeFileSync(file, '');
    expect(() => makeNeededCaches(file, root, 'npm test')).not.toThrow();
  });

  it.runIf(real)('npm works on a computer that has no npm cache yet', () => {
    const result = inSandbox('npm', ['cache', 'verify']);
    expect(result.stderr).not.toContain('root-owned');
    expect(result.status).toBe(0);
  }, 60_000);

  it.runIf(real)('the folder above the caches stays closed: programs a later npx would run cannot be planted there', () => {
    const result = inSandbox('sh', ['-c', 'mkdir -p "$HOME/.npm/_npx" || echo refused; mv "$HOME/.npm" "$HOME/.npm2" || echo refused; mkdir "$HOME/.cargo" || echo refused']);
    expect(result.stdout.match(/refused/g)).toHaveLength(3);
  }, 60_000);
});

describe('a goal\'s check beside the work', () => {
  it('has its own copy open, and nothing else of the state folder', () => {
    const project = path.join(process.env.CODOPTIC_STATE_DIR!, 'demo-1a2b');
    const copy = path.join(project, 'checks', 'beside-run-1');
    mkdirSync(path.join(copy, 'client'), { recursive: true });
    mkdirSync(path.join(project, 'checks', 'other'), { recursive: true });
    expect(ownCopyOf(path.join(copy, 'client'))?.endsWith(path.join('checks', 'beside-run-1'))).toBe(true);
    for (const closed of [path.join(project, 'checks'), path.join(project, 'checks', 'other'), path.join(project, 'goals', 'beside-run-1')]) expect(ownCopyOf(closed)).toBeNull();
  });

  it('a write the sandbox stopped is not a failure of the work', () => {
    expect(stoppedBySandbox("npm error EPERM: operation not permitted, mkdir '/p/node_modules/.x'")).toBe(true);
    expect(stoppedBySandbox('AssertionError: expected 3 to be 4')).toBe(false);
    expect(failureFromLeftOut('AssertionError: expected 3 to be 4')).toBe(false);
  });

  it.runIf(real)('passes a build that writes its output, and still reports one that fails', async () => {
    const { ValidationRunner } = await import('../validationRunner');
    writeFileSync(path.join(root, 'build.js'), "require('node:fs').mkdirSync('out'); require('node:fs').writeFileSync('out/a.js', '1');\n");
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app', scripts: { build: 'node build.js' } }));
    const sessionId = `beside-${Date.now()}`;
    const request = { sessionId, projectRoot: root, projectName: 'app', messages: [{ role: 'user', content: 'the build works' }], providerId: 'openai', mode: 'code' } as never;
    await createGoal({ condition: 'the build works', maxMs: 3_600_000, root, request });
    await updateGoal(sessionId, (record) => { record.runId = 'run-1'; record.checklist = ['R1: the build works']; });
    const ctx = { root, runId: 'run-1', ledger: new Map(), emit: vi.fn(async () => undefined), emitRuntime: vi.fn(async () => undefined) };
    const mission = await Mission.open(ctx as never, (await loadGoal(sessionId))!, { session: {} as never, prompt: 'the build works', runner: new ValidationRunner() as never });
    expect(await mission.watchCheck()).toMatchObject({ ran: true, passed: ['npm run build'], failed: [] });
    expect(existsSync(path.join(root, 'out'))).toBe(false);
    writeFileSync(path.join(root, 'build.js'), "throw new Error('no such colour');\n");
    expect(await mission.watchCheck()).toMatchObject({ ran: true, passed: [], failed: ['npm run build'] });
  }, 90_000);
});
