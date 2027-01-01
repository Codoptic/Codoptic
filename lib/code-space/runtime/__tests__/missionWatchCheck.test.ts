import { mkdir, mkdtemp, readFile, rm, writeFile, lstat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copySourcesForCheck } from '../mission/checkCopy';
import { Mission } from '../mission/mission';
import { createGoal, loadGoal, updateGoal } from '../goalStore';

// W1 point 1, the care point: the check that runs beside the agent runs in a copy of the sources. The project is not written, a frozen
// file the agent changed is not put back, and the copy holds the frozen body the check must read.

const saved = process.env.CODOPTIC_STATE_DIR;
let root: string;
let stateDir: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'watch-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'watch-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'app', scripts: { test: 'node test.js' } }));
  await writeFile(path.join(root, 'test.js'), 'process.exit(0)\n');
  await writeFile(path.join(root, '.env'), 'TOKEN=made-up\n');
  await mkdir(path.join(root, 'node_modules', 'dep'), { recursive: true });
  await writeFile(path.join(root, 'node_modules', 'dep', 'index.js'), 'module.exports = 1\n');
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src', 'app.js'), 'exports.ok = true\n');
});

afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

describe('copySourcesForCheck', () => {
  it('copies the sources, links the dependencies, and leaves out secrets and caches', async () => {
    const dest = path.join(stateDir, 'copy');
    expect(await copySourcesForCheck(root, dest)).toBe(true);
    expect(await readFile(path.join(dest, 'src', 'app.js'), 'utf8')).toBe('exports.ok = true\n');
    expect((await lstat(path.join(dest, 'node_modules'))).isSymbolicLink()).toBe(true);
    await expect(lstat(path.join(dest, '.env'))).rejects.toThrow();
    await rm(dest, { recursive: true, force: true });
  });

  it('refuses a copy that is too large, and leaves nothing behind', async () => {
    const dest = path.join(stateDir, 'too-big');
    expect(await copySourcesForCheck(root, dest, 4)).toBe(false);
    await expect(lstat(dest)).rejects.toThrow();
  });
});

describe('Mission.watchCheck', () => {
  it('runs the checks in a copy: the project is not written, and the copy holds the frozen file', async () => {
    const sessionId = `watch-check-${Date.now()}`;
    const runId = 'run-watch-check';
    const request = { sessionId, projectRoot: root, projectName: 'app', messages: [{ role: 'user', content: 'the tests pass' }], providerId: 'openai', mode: 'code' } as never;
    await createGoal({ condition: 'the tests pass', maxMs: 3_600_000, root, request });
    await updateGoal(sessionId, (record) => { record.runId = runId; record.checklist = ['R1: the tests pass']; });
    const goal = (await loadGoal(sessionId))!;
    const seen: Array<{ root: string; frozen: string | null; linked: boolean }> = [];
    const runner = {
      detectValidationCommands: async () => [{ kind: 'test', command: 'npm', args: ['run', 'test'], cwd: root }],
      runValidationCommands: vi.fn(async (dir: string) => {
        seen.push({
          root: dir,
          frozen: await readFile(path.join(dir, 'package.json'), 'utf8').catch(() => null),
          linked: (await lstat(path.join(dir, 'node_modules')).then((stat) => stat.isSymbolicLink()).catch(() => false)),
        });
        return [{ kind: 'test', command: 'npm run test', status: 'passed', output: 'ok', durationMs: 1 }];
      }),
    };
    const ctx = { root, runId, ledger: new Map(), emit: vi.fn(async () => undefined), emitRuntime: vi.fn(async () => undefined) };
    const mission = await Mission.open(ctx as never, goal, { session: {} as never, prompt: 'the tests pass', runner: runner as never });
    const frozenBody = await readFile(path.join(root, 'package.json'), 'utf8');

    // The agent changes the check's own file while it works: the copy must still hold the agreed body, and the project keeps the change.
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'app', scripts: { test: 'true' } }));
    const found = await mission.watchCheck();

    expect(found.ran).toBe(true);
    expect(found.passed).toEqual(['npm run test']);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.root).not.toBe(root);
    expect(seen[0]!.frozen).toBe(frozenBody);
    expect(seen[0]!.linked).toBe(true);
    expect(await readFile(path.join(root, 'package.json'), 'utf8')).toContain('"test":"true"');
    // The copy is removed when the check ends.
    await expect(lstat(seen[0]!.root)).rejects.toThrow();
    // Its result is kept apart from the goal's own result: a copy never counts as the final check (W1 review 5).
    const after = (await loadGoal(sessionId))!;
    expect(after.mission?.checks[0]?.inCopy?.result).toBe('passed');
    expect(after.mission?.checks[0]?.last).toBeUndefined();
  });
});
