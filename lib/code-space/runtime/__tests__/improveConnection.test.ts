import os from 'node:os';
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadState, saveState, type LoopState } from '@/lib/improve/state';
import { POST } from '@/app/api/code-space/goals/[sessionId]/route';
import { resumeGoals } from '../goalResume';
import { driveImprove, superviseImprove } from '../run/improveDriver';
import { copyDependencyFolders } from '@/lib/improve/gitPorts';
import { createGoal, createImproveGoal, loadGoal, updateGoal, type GoalRecord, type ImproveSettings } from '../goalStore';
import { improveId } from '../run/improveDriver';
import { git, makeImproveProject } from './improveProject';
import { resetPauseForTests, setPaused } from '../pauseSwitch';

// V2 piece 1 (V2_D.md), point by point. Each test runs against the real goal store and the real restart path.

const saved = { state: process.env.CODOPTIC_STATE_DIR, home: process.env.HOME, openai: process.env.OPENAI_API_KEY };
let base: string;
let project: string;
const SETTINGS: ImproveSettings = {
  command: 'node scripts/bench.mjs',
  rule: { kind: 'line', pattern: 'time: (\\d+) ms' },
  direction: 'lower',
  checksCommand: 'npm run check',
  runsPerMeasure: 3,
  maxRuns: 3,
  maxRounds: 3,
  noGainRounds: 8,
  measureTimeoutMs: 20_000,
  maxHours: 1,
};

beforeEach(async () => {
  base = await mkdtemp(path.join(process.cwd(), '.tmp-improve-conn-'));
  process.env.CODOPTIC_STATE_DIR = path.join(base, 'state');
  process.env.HOME = path.join(base, 'home');
  delete process.env.OPENAI_API_KEY;
  project = await makeImproveProject(base);
});

afterEach(async () => {
  resetPauseForTests();
  if (saved.state === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = saved.state;
  if (saved.home === undefined) delete process.env.HOME; else process.env.HOME = saved.home;
  if (saved.openai === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved.openai;
  await rm(base, { recursive: true, force: true });
});

function request(sessionId: string, providerId = 'local') {
  return { sessionId, projectRoot: project, projectName: 'demo', messages: [{ role: 'user' as const, content: 'Improve by number' }], mode: 'code' as const, model: 'm', providerId } as never;
}

async function improveGoal(sessionId: string, providerId = 'local'): Promise<GoalRecord> {
  return createImproveGoal({ settings: SETTINGS, root: project, sessionId, request: request(sessionId, providerId), maxMs: 3_600_000 });
}

/** A loop state as the driver leaves it, at a given status. */
function loopAt(goal: GoalRecord, status: LoopState["status"]): LoopState {
  const settings = { id: improveId(goal), projectRoot: project, command: SETTINGS.command, rule: SETTINGS.rule, direction: SETTINGS.direction, runsPerMeasure: 3, maxRuns: 7, noGainRounds: 8, timeLimitMs: 3_600_000, measureTimeoutMs: 20_000, protectProject: true };
  return { version: 1, settings, status, note: "", start: null, best: null, rounds: [], ruledOut: [], running: null, usedMs: 0, owner: null, createdAt: Date.now(), updatedAt: Date.now() } as unknown as LoopState;
}

/** A restart: every goal last written before `startedBefore` is a candidate. */
const restartAfter = () => Date.now() + 60_000;

describe('point 1: a restart runs an improve goal through the improve loop, not as an ordinary run', () => {
  it('an active improve goal is given to the improve loop, and no ordinary run is started for it', async () => {
    await improveGoal('p1-active');
    const ordinary: string[] = [];
    const improved: string[] = [];
    await resumeGoals(restartAfter(), async (goal) => { ordinary.push(goal.sessionId); }, async () => undefined, async (goal) => { improved.push(goal.sessionId); });
    expect(ordinary).toEqual([]);
    expect(improved).toEqual(['p1-active']);
  });

  it('a goal paused by an outage starts again by itself, as the loop paused', async () => {
    const goal = await improveGoal('p1-outage');
    await saveState(loopAt(goal, 'paused'));
    await updateGoal('p1-outage', (record) => { record.status = 'waiting'; });
    const improved: string[] = [];
    await resumeGoals(restartAfter(), async () => undefined, async () => undefined, async (g) => { improved.push(g.sessionId); });
    expect(improved).toEqual(['p1-outage']);
  });

  it('a goal the person stopped does not start again', async () => {
    const goal = await improveGoal('p1-stopped');
    await saveState(loopAt(goal, 'stopped'));
    await updateGoal('p1-stopped', (record) => { record.status = 'stopped'; });
    const improved: string[] = [];
    await resumeGoals(restartAfter(), async () => undefined, async () => undefined, async (g) => { improved.push(g.sessionId); });
    expect(improved).toEqual([]);
  });

  it('no key on the server: the goal waits, and the person is asked once', async () => {
    await improveGoal('p1-key', 'openai');
    const asked: string[] = [];
    const improved: string[] = [];
    const ask = async (goal: GoalRecord) => { asked.push(goal.sessionId); };
    const run = async (g: GoalRecord) => { improved.push(g.sessionId); };
    await resumeGoals(restartAfter(), async () => undefined, ask, run);
    await resumeGoals(restartAfter(), async () => undefined, ask, run);
    expect(improved).toEqual([]);
    expect(asked).toEqual(['p1-key']);
    expect((await loadGoal('p1-key'))?.status).toBe('waiting');
  });

  it('pause all holds an improve goal back', async () => {
    await improveGoal('p1-paused');
    setPaused(true);
    const improved: string[] = [];
    await resumeGoals(restartAfter(), async () => undefined, async () => undefined, async (g) => { improved.push(g.sessionId); });
    expect(improved).toEqual([]);
  });

  it('an ordinary goal is still given to the ordinary run path', async () => {
    await createGoal({ condition: 'the tests pass', maxMs: 3_600_000, root: project, request: { sessionId: 'p1-plain', projectRoot: project, projectName: 'demo', messages: [{ role: 'user', content: 'the tests pass' }], mode: 'code', providerId: 'local', model: 'm' } as never });
    const ordinary: string[] = [];
    await resumeGoals(restartAfter(), async (goal) => { ordinary.push(goal.sessionId); }, async () => undefined, async () => undefined);
    expect(ordinary).toEqual(['p1-plain']);
  });
});

describe('point 1: an outage pause is tried again by the loop, after the waits', () => {
  it('the supervised loop waits after an outage and runs the next try itself', async () => {
    const { superviseImprove } = await import('../run/improveDriver');
    const goal = await improveGoal('p1-supervised');
    let calls = 0;
    const state = await superviseImprove({
      goal,
      runTry: async ({ folder, sessionId }) => {
        calls += 1;
        if (calls === 1) return 'The model could not be reached.';
        const { writeFile } = await import('node:fs/promises');
        const round = Number(/-try-(\d+)$/.exec(sessionId)?.[1]);
        await writeFile(path.join(folder, 'src', 'speed.ts'), `export const DELAY = ${round === 1 ? 100 : 200};\n`);
        return null;
      },
      session: null,
      folderBase: path.join(base, 'folders'),
      waitUnitMs: 5,
    });
    expect(calls).toBeGreaterThan(1);
    expect(state.rounds[0]).toMatchObject({ n: 1, status: 'kept' });
  }, 120_000);
});

describe('point 2: packages in a try', () => {
  /** A project whose measure needs a package from node_modules. node_modules is ignored by git, as in most projects. */
  async function withPackage(): Promise<void> {
    await fs.writeFile(path.join(project, '.gitignore'), 'node_modules/\n');
    await fs.writeFile(path.join(project, 'scripts', 'dep-bench.mjs'), `import { readFileSync } from 'node:fs';
import { base } from 'fake-dep';
const delay = Number(/DELAY = (\\d+)/.exec(readFileSync('src/speed.ts', 'utf8'))[1]);
console.log(\`time: \${base + delay} ms\`);
`);
    git(project, ['add', '-A']);
    git(project, ['commit', '-q', '-m', 'bench needs a package']);
    await fs.mkdir(path.join(project, 'node_modules', 'fake-dep'), { recursive: true });
    await fs.writeFile(path.join(project, 'node_modules', 'fake-dep', 'package.json'), JSON.stringify({ name: 'fake-dep', type: 'module', main: 'index.mjs' }));
    await fs.writeFile(path.join(project, 'node_modules', 'fake-dep', 'index.mjs'), 'export const base = 100;\n');
  }

  it('a try has the project\'s installed packages, so the measure runs there', async () => {
    await withPackage();
    const goal = await createImproveGoal({ settings: { ...SETTINGS, command: 'node scripts/dep-bench.mjs', maxRounds: 1 }, root: project, sessionId: 'p2-deps', request: request('p2-deps'), maxMs: 3_600_000 });
    const { driveImprove } = await import('../run/improveDriver');
    const state = await driveImprove({
      goal,
      runTry: async ({ folder, sessionId }) => {
        const round = Number(/-try-(\d+)$/.exec(sessionId)?.[1]);
        await fs.writeFile(path.join(folder, 'src', 'speed.ts'), `export const DELAY = ${round === 1 ? 100 : 200};\n`);
        return null;
      },
      session: null,
      folderBase: path.join(base, 'folders'),
    });
    expect(state.start?.median).toBe(300);
    expect(state.rounds[0]).toMatchObject({ n: 1, status: 'kept' });
  }, 120_000);

  it('a package a try installs never reaches the person\'s node_modules, and is not committed', async () => {
    await withPackage();
    const goal = await createImproveGoal({ settings: { ...SETTINGS, command: 'node scripts/dep-bench.mjs', maxRounds: 1 }, root: project, sessionId: 'p2-install', request: request('p2-install'), maxMs: 3_600_000 });
    const { driveImprove } = await import('../run/improveDriver');
    const state = await driveImprove({
      goal,
      runTry: async ({ folder }) => {
        // What an install inside a try does: it writes a package into the try's node_modules, and changes the program.
        await fs.mkdir(path.join(folder, 'node_modules', 'newpkg'), { recursive: true });
        await fs.writeFile(path.join(folder, 'node_modules', 'newpkg', 'index.mjs'), 'export {};\n');
        await fs.writeFile(path.join(folder, 'src', 'speed.ts'), 'export const DELAY = 100;\n');
        return null;
      },
      session: null,
      folderBase: path.join(base, 'folders'),
    });
    expect(existsSync(path.join(project, 'node_modules', 'newpkg'))).toBe(false);
    const kept = state.rounds.find((round) => round.status === 'kept');
    expect(kept?.files).toEqual(['src/speed.ts']);
    expect(git(project, ['show', '--name-only', '--format=', kept!.branch!]).split('\n')).toEqual(['src/speed.ts']);
  }, 120_000);
});

describe('point 3: one loop per improve goal, not per session', () => {
  it('a second improve goal in the same chat runs its own loop with its own settings', async () => {
    const { driveImprove } = await import('../run/improveDriver');
    const runTry = (delay: number) => async ({ folder }: { folder: string }) => {
      await fs.writeFile(path.join(folder, 'src', 'speed.ts'), `export const DELAY = ${delay};\n`);
      return null;
    };
    const first = await improveGoal('p3-chat');
    const firstState = await driveImprove({ goal: first, runTry: runTry(100), session: null, folderBase: path.join(base, 'folders'), waitUnitMs: 5 });
    expect(firstState.status).toBe('out_of_rounds');

    const second = await createImproveGoal({ settings: { ...SETTINGS, maxRounds: 2 }, root: project, sessionId: 'p3-chat', request: request('p3-chat'), maxMs: 3_600_000 });
    const secondState = await driveImprove({ goal: second, runTry: runTry(50), session: null, folderBase: path.join(base, 'folders') });
    expect(secondState.settings.maxRounds).toBe(2);
    expect(secondState.settings.id).not.toBe(firstState.settings.id);
    expect(secondState.rounds.find((round) => round.status === 'kept')?.branch).toMatch(/^improve\/imp-[0-9a-f]+\/1$/);
    expect(secondState.rounds.find((round) => round.status === 'kept')?.branch).not.toBe(firstState.rounds.find((round) => round.status === 'kept')?.branch);
    expect(git(project, ['branch', '--list', 'improve/*']).split('\n').filter(Boolean)).toHaveLength(2);
  }, 120_000);
});

describe('point 4: starting over something that runs', () => {
  const startBody = () => JSON.stringify({ projectRoot: project, projectName: 'demo', improve: SETTINGS, model: 'test', providerId: 'local', apiKey: '' });
  const start = (sessionId: string) => POST(new Request('http://x', { method: 'POST', body: startBody() }), { params: Promise.resolve({ sessionId }) });

  it('an ordinary goal still running in the chat is not overwritten: 409 with words', async () => {
    await createGoal({ condition: 'the tests pass', maxMs: 3_600_000, root: project, request: { sessionId: 'p4-goal', projectRoot: project, projectName: 'demo', messages: [{ role: 'user', content: 'the tests pass' }], mode: 'code', providerId: 'local', model: 'm' } as never });
    const response = await start('p4-goal');
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toMatch(/goal/i);
    expect((await loadGoal('p4-goal'))?.goalKind).toBeUndefined();
  });

  it('an improve goal that is waiting after an outage is not overwritten', async () => {
    const goal = await improveGoal('p4-waiting');
    await updateGoal('p4-waiting', (record) => { record.status = 'waiting'; });
    const response = await start('p4-waiting');
    expect(response.status).toBe(409);
    expect((await loadGoal('p4-waiting'))?.createdAt).toBe(goal.createdAt);
  });

  it('an improve goal that has ended can be replaced', async () => {
    const goal = await improveGoal('p4-ended');
    await updateGoal('p4-ended', (record) => { record.status = 'stopped'; });
    const response = await start('p4-ended');
    expect(response.status).toBe(202);
    expect((await loadGoal('p4-ended'))?.createdAt).not.toBe(goal.createdAt);
    const { stopImprove } = await import('../run/improveDriver');
    // Stop, then wait until the loop has really ended: the test's folder is removed after this.
    while (stopImprove('p4-ended')) await new Promise((resolve) => setTimeout(resolve, 20));
  });
});

describe('point 5: Stop during the agent\'s turn, and Stop after a restart', () => {
  it('an agent error that comes from a stopped run ends the loop stopped, not paused', async () => {
    const { driveImprove, stopImprove, improveId: id2 } = await import('../run/improveDriver');
    const goal = await improveGoal('p5-turn');
    const run = driveImprove({
      goal,
      runTry: async ({ signal }) => {
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        return 'The run stopped with an error.';
      },
      session: null,
      folderBase: path.join(base, 'folders'),
    });
    // Stop only once the agent's turn is under way: the try is recorded as running.
    for (let i = 0; i < 600 && !(await loadState(id2(goal)))?.running; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    stopImprove('p5-turn');
    const state = await run;
    expect(state.status).toBe('stopped');
    expect((await loadGoal('p5-turn'))?.status).toBe('stopped');
  }, 60_000);

  it('Stop after a restart, when no loop runs in this process, marks the goal stopped', async () => {
    const { DELETE } = await import('@/app/api/code-space/goals/[sessionId]/route');
    const goal = await improveGoal('p5-restart');
    await saveState({ ...loopAt(goal, 'running'), owner: { pid: 2_147_483_600, at: Date.now() } } as LoopState);
    const response = await DELETE(new Request('http://x', { method: 'DELETE' }), { params: Promise.resolve({ sessionId: 'p5-restart' }) });
    expect(await response.json()).toEqual({ stopped: true });
    expect((await loadGoal('p5-restart'))?.status).toBe('stopped');
    expect((await loadState(improveId(goal)))?.status).toBe('stopped');
  });
});

describe('point 6: notes to the agent', () => {
  const note = (sessionId: string, text: string) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ note: text }) }), { params: Promise.resolve({ sessionId }) });

  it('a note survives an outage and reaches the first turn that works, then is removed', async () => {
    const { driveImprove } = await import('../run/improveDriver');
    await improveGoal('p6-outage');
    expect((await note('p6-outage', 'Try the cache first.')).status).toBe(200);
    const down = await driveImprove({ goal: (await loadGoal('p6-outage'))!, runTry: async () => 'The model could not be reached.', session: null, folderBase: path.join(base, 'folders') });
    expect(down.status).toBe('paused');
    expect((await loadGoal('p6-outage'))?.improveNotes).toEqual(['Try the cache first.']);

    const prompts: string[] = [];
    await driveImprove({
      goal: (await loadGoal('p6-outage'))!,
      runTry: async ({ folder, prompt, sessionId }) => {
        prompts.push(prompt);
        const round = Number(/-try-(\d+)$/.exec(sessionId)?.[1]);
        await fs.writeFile(path.join(folder, 'src', 'speed.ts'), `export const DELAY = ${round === 1 ? 100 : 200};\n`);
        return null;
      },
      session: null,
      folderBase: path.join(base, 'folders'),
    });
    expect(prompts[0]).toContain('Try the cache first.');
    expect((await loadGoal('p6-outage'))?.improveNotes).toEqual([]);
  }, 120_000);

  it('a note written while a turn runs stays for the next turn', async () => {
    const { driveImprove } = await import('../run/improveDriver');
    const goal = await improveGoal('p6-meanwhile');
    await note('p6-meanwhile', 'First note.');
    await driveImprove({
      goal: (await loadGoal('p6-meanwhile'))!,
      runTry: async ({ folder, sessionId }) => {
        await note('p6-meanwhile', 'Written during the turn.');
        const round = Number(/-try-(\d+)$/.exec(sessionId)?.[1]);
        await fs.writeFile(path.join(folder, 'src', 'speed.ts'), `export const DELAY = ${round === 1 ? 100 : 200};\n`);
        return null;
      },
      session: null,
      folderBase: path.join(base, 'folders'),
      waitUnitMs: 5,
    });
    expect((await loadGoal('p6-meanwhile'))?.improveNotes).toEqual(['Written during the turn.']);
    expect(goal.sessionId).toBe('p6-meanwhile');
  }, 120_000);

  it('a note to a chat with no improve goal, or with one that has ended, is refused with 404 and words', async () => {
    await createGoal({ condition: 'the tests pass', maxMs: 3_600_000, root: project, request: { sessionId: 'p6-plain', projectRoot: project, projectName: 'demo', messages: [{ role: 'user', content: 'the tests pass' }], mode: 'code', providerId: 'local', model: 'm' } as never });
    const plain = await note('p6-plain', 'A note.');
    expect(plain.status).toBe(404);
    expect(((await plain.json()) as { error: string }).error).toMatch(/improve-by-number/);
    expect((await loadGoal('p6-plain'))?.improveNotes).toBeUndefined();

    await improveGoal('p6-ended');
    await updateGoal('p6-ended', (record) => { record.status = 'met'; });
    expect((await note('p6-ended', 'Too late.')).status).toBe(404);
  });
});

describe('point 7: a measure that can prove a gain, and one that can tell anything', () => {
  it('fewer than 7 runs a side is raised to 7, and the goal says so', async () => {
    const { driveImprove } = await import('../run/improveDriver');
    const goal = await createImproveGoal({ settings: { ...SETTINGS, maxRuns: 3, runsPerMeasure: 3 }, root: project, sessionId: 'p7-runs', request: request('p7-runs'), maxMs: 3_600_000 });
    const state = await driveImprove({ goal, runTry: async () => 'The model could not be reached.', session: null, folderBase: path.join(base, 'folders'), waitUnitMs: 5 });
    expect(state.settings.maxRuns).toBe(7);
    expect((await loadGoal('p7-runs'))?.note).toMatch(/at least 7 runs a side/);
  }, 120_000);

  it('a measure that gives 0 on every run ends with words that say it is too coarse', async () => {
    const { driveImprove } = await import('../run/improveDriver');
    const goal = await createImproveGoal({ settings: { ...SETTINGS, command: `node -e "console.log('time: 0 ms')"` }, root: project, sessionId: 'p7-coarse', request: request('p7-coarse'), maxMs: 3_600_000 });
    const state = await driveImprove({ goal, runTry: async () => 'The model could not be reached.', session: null, folderBase: path.join(base, 'folders') });
    expect(state.status).toBe('stuck');
    expect(state.note).toMatch(/too coarse to tell/);
  }, 120_000);
});

describe('ordinary numbers, folders and waits (coordinator review)', () => {
  const started = (sessionId: string, settings: Partial<ImproveSettings>) => createImproveGoal({ settings: { ...SETTINGS, ...settings }, root: project, sessionId, request: request(sessionId), maxMs: 3_600_000 });

  it('a number that starts at 0 and should go up (tests passing, coverage) is not called too coarse', async () => {
    const goal = await started('r-up', { command: `node -e "console.log('time: 0 ms')"`, direction: 'higher' });
    const state = await driveImprove({ goal, runTry: async () => 'The model could not be reached.', session: null, folderBase: path.join(base, 'folders') });
    expect(state.status).toBe('paused');
    expect(state.start?.median).toBe(0);
  }, 120_000);

  it('a count already at its target of 0 is met, not too coarse', async () => {
    const goal = await started('r-zero', { command: `node -e "console.log('time: 0 ms')"`, target: 0 });
    const state = await driveImprove({ goal, runTry: async () => 'The model could not be reached.', session: null, folderBase: path.join(base, 'folders') });
    expect(state.status).toBe('met');
  }, 120_000);

  it('leaves no folder behind once the loop has ended, and keeps them while it is paused', async () => {
    const folders = path.join(base, 'folders');
    const left = async () => (await fs.readdir(path.join(folders, 'tries')).catch(() => [] as string[])).length;
    const paused = await started('r-paused', {});
    await driveImprove({ goal: paused, runTry: async () => 'The model could not be reached.', session: null, folderBase: folders });
    expect(await left()).toBe(1);
    const stop = new AbortController();
    const stopped = await started('r-stopped', {});
    const other = path.join(base, 'folders-2');
    const state = await driveImprove({ goal: stopped, runTry: async () => { stop.abort(); return null; }, session: null, folderBase: other, signal: stop.signal });
    expect(state.status).toBe('stopped');
    expect(await fs.readdir(path.join(other, 'tries'))).toEqual([]);
    expect(git(project, ['worktree', 'list']).split('\n').filter((line) => line.includes('folders-2'))).toEqual([]);
  }, 120_000);

  it('the waits after an outage start short again once a round has been finished', async () => {
    const goal = await started('r-waits', { maxRounds: 2 });
    const notes: string[] = [];
    let call = 0;
    // Outage, outage, a round, outage, a round.
    const answers = ['down', 'down', null, 'down', null];
    await superviseImprove({
      goal, session: null, folderBase: path.join(base, 'folders'), waitUnitMs: 1,
      runTry: async () => answers[call++] ?? null,
      onWait: (minutes) => notes.push(String(minutes)),
    });
    expect(notes).toEqual(['1', '2', '1']);
  }, 120_000);

  it('a loop stopped before its starting number was measured measures it when it goes on', async () => {
    const goal = await started('r-start', { maxRounds: 1 });
    const folders = path.join(base, 'folders');
    const first = await driveImprove({ goal, runTry: async () => 'The model could not be reached.', session: null, folderBase: folders });
    // What a server that died during the first measure leaves: the best version is named, and there is no starting number.
    await saveState({ ...first, status: 'running', start: null, best: { ...first.best!, runs: [], median: 0 }, owner: { pid: 2_147_483_600, at: Date.now() } } as LoopState);
    const resumed = await driveImprove({ goal, runTry: async () => 'The model could not be reached.', session: null, folderBase: folders });
    expect(resumed.start?.median).toBe(first.start?.median);
    expect(resumed.best?.median).toBe(first.start?.median);
    expect(resumed.best?.commit).toBe(first.best?.commit);
  }, 120_000);

  it('a loop whose folders were cleared while it was paused goes on from its best version', async () => {
    const goal = await started('r-cleared', { maxRounds: 1 });
    const folders = path.join(base, 'folders');
    await driveImprove({ goal, runTry: async () => 'The model could not be reached.', session: null, folderBase: folders });
    await rm(folders, { recursive: true, force: true });
    const resumed = await driveImprove({
      goal, session: null, folderBase: folders,
      runTry: async ({ folder }: { folder: string }) => { await fs.writeFile(path.join(folder, 'src', 'speed.ts'), 'export const DELAY = 100;\n'); return null; },
      judge: async () => ({ realGain: true, reason: 'faster' }),
    });
    expect(resumed.status).toBe('out_of_rounds');
    expect(resumed.rounds[0]?.status).toBe('kept');
    expect(resumed.best?.median).toBe(100);
  }, 120_000);

  it('copying packages does not hold up the app', async () => {
    const from = path.join(base, 'pk');
    await fs.mkdir(path.join(from, 'node_modules'), { recursive: true });
    await fs.writeFile(path.join(from, '.gitignore'), 'node_modules/\n');
    for (let i = 0; i < 400; i += 1) await fs.writeFile(path.join(from, 'node_modules', `f${i}.js`), 'x');
    git(from, ['init', '-q']);
    await fs.mkdir(path.join(base, 'pk-copy'));
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 1);
    expect(await copyDependencyFolders(from, path.join(base, 'pk-copy'))).toEqual(['node_modules']);
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
    expect(await fs.readdir(path.join(base, 'pk-copy', 'node_modules'))).toHaveLength(400);
  });
});

describe('point 8: a target the starting version already meets', () => {
  it('ends met at once, with no try made, after the confirming runs', async () => {
    const { driveImprove } = await import('../run/improveDriver');
    const goal = await createImproveGoal({ settings: { ...SETTINGS, target: 250 }, root: project, sessionId: 'p8-met', request: request('p8-met'), maxMs: 3_600_000 });
    let tries = 0;
    const state = await driveImprove({ goal, runTry: async () => { tries += 1; return null; }, session: null, folderBase: path.join(base, 'folders') });
    expect(state.status).toBe('met');
    expect(state.rounds).toHaveLength(0);
    expect(tries).toBe(0);
    expect(state.note).toMatch(/already reached at the start/);
  }, 120_000);
});

describe('point 9: the person\'s unsaved changes, and a folder that is not a whole git project', () => {
  const down = async () => 'The model could not be reached.';

  it('the first note says how many files with changes are left out of the run', async () => {
    await fs.writeFile(path.join(project, 'src', 'speed.ts'), 'export const DELAY = 150;\n');
    await fs.writeFile(path.join(project, 'notes.txt'), 'not saved yet\n');
    const goal = await improveGoal('p9-dirty');
    await driveImprove({ goal, runTry: down, session: null, folderBase: path.join(base, 'folders'), waitUnitMs: 5 });
    expect((await loadGoal('p9-dirty'))?.note).toMatch(/2 files with changes in your folder are not in this run/);
  }, 120_000);

  it('a folder that is not a git project is refused with words', async () => {
    const plain = await mkdtemp(path.join(os.tmpdir(), 'codoptic-plain-'));
    try {
      await fs.mkdir(path.join(plain, 'scripts'), { recursive: true });
      await fs.writeFile(path.join(plain, 'scripts', 'bench.mjs'), "console.log('time: 1 ms');\n");
      const goal = await createImproveGoal({ settings: SETTINGS, root: plain, sessionId: 'p9-plain', request: request('p9-plain'), maxMs: 3_600_000 });
      await expect(driveImprove({ goal, runTry: down, session: null, folderBase: path.join(base, 'folders') })).rejects.toThrow(/not a git project/);
      expect((await loadGoal('p9-plain'))?.status).toBe('failed');
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });

  it('a git project with no commit yet is refused with words', async () => {
    const fresh = path.join(base, 'fresh');
    await fs.mkdir(fresh, { recursive: true });
    git(fresh, ['init', '-q', '-b', 'main']);
    const goal = await createImproveGoal({ settings: SETTINGS, root: fresh, sessionId: 'p9-fresh', request: request('p9-fresh'), maxMs: 3_600_000 });
    await expect(driveImprove({ goal, runTry: down, session: null, folderBase: path.join(base, 'folders') })).rejects.toThrow(/no commit yet/);
  });

  it('a folder inside a bigger git project is refused with words, not measured in the wrong place', async () => {
    const outer = path.join(base, 'outer');
    await fs.mkdir(path.join(outer, 'sub', 'scripts'), { recursive: true });
    await fs.writeFile(path.join(outer, 'sub', 'scripts', 'bench.mjs'), "console.log('time: 1 ms');\n");
    git(outer, ['init', '-q', '-b', 'main']);
    git(outer, ['add', '-A']);
    git(outer, ['commit', '-q', '-m', 'outer']);
    const goal = await createImproveGoal({ settings: SETTINGS, root: path.join(outer, 'sub'), sessionId: 'p9-sub', request: request('p9-sub'), maxMs: 3_600_000 });
    await expect(driveImprove({ goal, runTry: down, session: null, folderBase: path.join(base, 'folders') })).rejects.toThrow(/top folder of the git project/);
  });
});

describe('point 10: checks and measure get the environment the run\'s own commands get', () => {
  it('a key in the server\'s environment does not reach the measure or the checks', async () => {
    const { driveImprove } = await import('../run/improveDriver');
    const before = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-planted-fake-0123456789abcdef';
    try {
      const probe = `process.env.OPENAI_API_KEY ? 999 : 5`;
      const goal = await createImproveGoal({
        settings: { ...SETTINGS, command: `node -e "console.log('time: ' + (${probe}) + ' ms')"`, checksCommand: `node -e "process.exit(process.env.OPENAI_API_KEY ? 3 : 0)"` },
        root: project, sessionId: 'p10-env', request: request('p10-env'), maxMs: 3_600_000,
      });
      const state = await driveImprove({ goal, runTry: async () => 'The model could not be reached.', session: null, folderBase: path.join(base, 'folders'), waitUnitMs: 5 });
      expect(state.start?.median).toBe(5);
      expect(state.note).not.toMatch(/checks exit with code 3/);
    } finally {
      if (before === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = before;
    }
  }, 120_000);
});

describe('point 11: a try folder removed by hand while git still lists it', () => {
  it('the next start of that try works, and another stale registration is left alone', async () => {
    const { gitFolderPorts } = await import('@/lib/improve/gitPorts');
    const ports = gitFolderPorts({ projectRoot: project, folderRoot: path.join(base, 'tries') });
    const head = git(project, ['rev-parse', 'HEAD']);
    await ports.makeFolder('stale-try-1', head);
    await rm(ports.pathOf('stale-try-1'), { recursive: true, force: true });
    // Someone else's stale registration, which this loop must not clear.
    await ports.makeFolder('other-try-1', head);
    await rm(ports.pathOf('other-try-1'), { recursive: true, force: true });

    await expect(ports.makeFolder('stale-try-1', head)).resolves.toBeUndefined();
    expect(existsSync(ports.pathOf('stale-try-1'))).toBe(true);

    await ports.removeFolder('stale-try-1');
    expect(git(project, ['worktree', 'list', '--porcelain'])).toContain(ports.pathOf('other-try-1'));
  });
});

describe('point 12: the idea is the agent\'s own line, not the "Not verified" note', () => {
  it('a round whose first text is a "Not verified" note takes the agent\'s own line as its idea', async () => {
    const { driveImprove } = await import('../run/improveDriver');
    const goal = await improveGoal('p12-idea');
    const state = await driveImprove({
      goal,
      runTry: async ({ folder, sessionId, onText }) => {
        onText('Not verified: its last check failed.', true);
        onText('Cut the wait in half.', true);
        const round = Number(/-try-(\d+)$/.exec(sessionId)?.[1]);
        await fs.writeFile(path.join(folder, 'src', 'speed.ts'), `export const DELAY = ${round === 1 ? 100 : 200};\n`);
        return null;
      },
      session: null,
      folderBase: path.join(base, 'folders'),
      waitUnitMs: 5,
    });
    expect(state.rounds[0]?.idea).toBe('Cut the wait in half.');
  }, 120_000);
});

describe('point 13: the time limit counts the first measure', () => {
  it('the first measure is working time, so it is counted against the limit', async () => {
    const { driveImprove } = await import('../run/improveDriver');
    const goal = await improveGoal('p13-time');
    const state = await driveImprove({ goal, runTry: async () => 'The model could not be reached.', session: null, folderBase: path.join(base, 'folders'), waitUnitMs: 5 });
    expect(state.status).toBe('paused');
    expect(state.usedMs).toBeGreaterThan(0);
  }, 120_000);
});
