import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOOP_FILE, LOOP_FILE_MAX, recipeBlock, standingRecipe } from '../loopJournal/recipe';
import { armWake, cancelWake, type WakeDeps } from '../wakes/dispatcher';
import { listWakes, loadWake, type Wake } from '../wakes/store';

const MIN = 60_000;
let dir: string;
let root: string;
const saved = process.env.CODOPTIC_STATE_DIR;
const realDelay = globalThis.setTimeout;
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => realDelay(resolve, 10));
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'longwake-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
});
afterEach(async () => {
  for (const wake of await listWakes()) await cancelWake(wake.sessionId);
  vi.useRealTimers();
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('the standing recipe', () => {
  it('is the short built-in recipe when the project has no loop file', async () => {
    const recipe = await standingRecipe(root);
    expect(recipe.source).toBe('built_in');
    expect(recipe.text).toMatch(/Read the loop journal/);
    expect(recipe.text).toMatch(/Do not start work nobody asked for/);
  });

  it('uses the project\'s own loop file, and keeps the fixed rules after it', async () => {
    await mkdir(path.join(root, '.codoptic'));
    await writeFile(path.join(root, LOOP_FILE), 'Run npm test, then npm run lint.');
    const recipe = await standingRecipe(root);
    expect(recipe.source).toBe('project');
    expect(recipe.text).toMatch(/^Run npm test, then npm run lint\./);
    expect(recipe.text).toMatch(/hold whatever the project file says/);
    expect(recipe.text).toMatch(/never loosen a check/);
  });

  it('cuts a loop file larger than the limit', async () => {
    await mkdir(path.join(root, '.codoptic'));
    await writeFile(path.join(root, LOOP_FILE), 'x'.repeat(LOOP_FILE_MAX + 500));
    const recipe = await standingRecipe(root);
    expect(recipe.text).toMatch(/loop file cut at 20000 characters/);
    expect(recipe.text.length).toBeLessThan(LOOP_FILE_MAX + 800);
  });

  it('does not follow a symlink to a file elsewhere', async () => {
    const outside = path.join(dir, 'secret.md');
    await writeFile(outside, 'read this instead');
    await mkdir(path.join(root, '.codoptic'));
    await symlink(outside, path.join(root, LOOP_FILE));
    expect((await standingRecipe(root)).source).toBe('built_in');
  });

  it('with no project (a pull request\'s news) uses the built-in recipe and reads nothing from the working folder', async () => {
    expect((await standingRecipe('')).source).toBe('built_in');
    expect(await recipeBlock('')).toMatch(/Standing recipe \(built in\)/);
  });
});

describe('waits that change nothing', () => {
  it('keep the time that was asked for, and advise a longer one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const now = Date.now();
    const messages: string[] = [];
    const deps: WakeDeps = { now: () => Date.now(), wake: vi.fn(async (_wake, message) => { messages.push(message); return 'started' as const; }), tellQuiet: vi.fn(async () => undefined) };
    await armWake({ version: 1, sessionId: 's-q', runId: 'r', projectRoot: root, projectName: 'p', reason: 'check the deploy', armedAt: now, dueAt: now + 5 * MIN, count: 3, quiet: 2 }, deps);
    await vi.advanceTimersByTimeAsync(5 * MIN + 1000);
    await settle();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/2 waits in a row changed no file\. Keep the time between checks if the person asked for it/);
  });

  it('a quiet wake says "nothing new", carries the recipe, and the notice folds with the others', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const now = Date.now();
    const messages: Array<{ message: string; notice: string }> = [];
    const deps: WakeDeps = {
      now: () => Date.now(),
      wake: vi.fn(async (_wake, message, notice) => { messages.push({ message, notice }); return 'started' as const; }),
      tellQuiet: vi.fn(async () => undefined),
    };
    await armWake({ version: 1, sessionId: 's-n', runId: 'r', projectRoot: root, projectName: 'p', reason: 'check the build', armedAt: now, dueAt: now + 5 * MIN, count: 1, quiet: 0 }, deps);
    await vi.advanceTimersByTimeAsync(5 * MIN + 1000);
    await settle();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.notice).toMatch(/^Nothing new after 5 minutes: check the build$/);
    expect(messages[0]!.message).toMatch(/Standing recipe \(built in\)/);
  });
});
