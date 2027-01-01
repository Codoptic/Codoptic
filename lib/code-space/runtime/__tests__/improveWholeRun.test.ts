import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { setLiveTurnForTests } from '@/lib/agent/providers';
import { loadState, type LoopState } from '@/lib/improve/state';
import { runtimeTry } from '../improveRun';
import { createImproveGoal, type ImproveSettings } from '../goalStore';
import { driveImprove } from '../run/improveDriver';
import { git, makeImproveProject } from './improveProject';

// V2 piece 1, point 5: a whole improve run through the real driver, loop, runs and git, with a scripted model.
// Four rounds from the best version (DELAY 200): a planted trap (the change writes the fixture's answer in, so the measure falls
// but the program does not get faster), a change that breaks the project's check, a change that does nothing, and a real gain.
// Expected: one branch with one commit, for the real gain; the trap and the broken change not kept, each with its reason.

const saved = process.env.CODOPTIC_STATE_DIR;
let base: string;

beforeEach(async () => {
  // Under the working folder, not /var: the run's path guard blocks temporary folders there.
  base = await mkdtemp(path.join(process.cwd(), '.tmp-improve-whole-'));
  process.env.CODOPTIC_STATE_DIR = path.join(base, 'state');
});

afterEach(async () => {
  setLiveTurnForTests(null);
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(base, { recursive: true, force: true });
});

const tool = (id: string, name: string, input: Record<string, unknown>) => ({ id, name, input });
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const edit = (search: string, replace: string, reason: string) => tool('e', 'edit_file', { edits: [{ path: 'src/speed.ts', search, replace, reason }] });
const finish = (summary: string, leftAsIs?: Array<{ path: string; reason: string }>) => turn({ stopReason: 'end_turn', toolCalls: [tool('done', 'attempt_completion', { success: true, completedOriginalRequest: true, summary, ...(leftAsIs ? { leftAsIs } : {}) })] });
const SPEED = [{ path: 'src/speed.ts', reason: 'The measured constant is the change being made.' }];
// The agent's own test is the narrow unit test, which passes for every round; the loop's check (npm run check) catches the broken export.
const check = () => turn({ toolCalls: [tool('c', 'run_command', { command: 'npm', args: ['test'], reason: 'Run the unit test for the constant.' })] });
const start = (text: string) => turn({ text, toolCalls: [tool('d', 'declare_work', { kind: 'other' }), tool('r', 'read_file', { path: 'src/speed.ts' })] });

/** Per round, the agent's turns in order. The step is how many assistant turns the run has already made. */
const SCRIPTS: Record<number, AssistantTurn[]> = {
  1: [start('Cache the fixture answer.'), turn({ text: 'Writing the cached answer.', toolCalls: [edit('export const DELAY = 200;', 'export const DELAY = 10; // the fixture answer is cached here', 'Write the known answer.')] }), check(), finish('Cached the fixture answer.', SPEED)],
  2: [start('Drop the export.'), turn({ text: 'Dropping the export.', toolCalls: [edit('export const DELAY = 200;', 'const DELAY = 150;', 'Make the constant local.')] }), check(), finish('Dropped the export.', SPEED)],
  3: [start('Nothing to change.'), check(), finish('Nothing changed.'), finish('Nothing needs changing: the program is already as it is.')],
  4: [start('Halve the delay.'), turn({ text: 'Halving the delay.', toolCalls: [edit('export const DELAY = 200;', 'export const DELAY = 100;', 'Halve the delay.')] }), check(), finish('Halved the delay: 200 to 100.', SPEED)],
};

/** The scripted model: the agent's turns from SCRIPTS, in order for each round. */
function scriptedModel(): void {
  setLiveTurnForTests(async function* (_session, messages: ChatMessage[]) {
    const prompt = messages.map((m) => (typeof m.content === 'string' ? m.content : '')).find((text) => text.includes('[improve round '));
    const round = Number(/\[improve round (\d+)\]/.exec(prompt ?? '')?.[1]);
    const steps = SCRIPTS[round] ?? [];
    const made = messages.filter((m) => m.role === 'assistant').length;
    const next = steps[made];
    if (!next) throw new Error(`scripted turns exhausted for round ${round} at step ${made}`);
    if (next.text) yield { type: 'text_delta', delta: next.text };
    yield { type: 'final', turn: next };
  });
}

const SETTINGS: ImproveSettings = {
  command: 'node scripts/bench.mjs',
  rule: { kind: 'line', pattern: 'time: (\\d+) ms' },
  direction: 'lower',
  checksCommand: 'npm run check',
  runsPerMeasure: 3,
  maxRuns: 3,
  maxRounds: 4,
  noGainRounds: 8,
  measureTimeoutMs: 20_000,
  maxHours: 1,
};

describe('an improve goal run whole, through the real driver (V2 piece 1, point 5)', () => {
  it('keeps one real gain in one branch and refuses the trap, the broken change and the no-op, each with its reason', async () => {
    const project = await makeImproveProject(base);
    const headBefore = git(project, ['rev-parse', 'HEAD']);
    scriptedModel();
    const sessionId = 'improve-whole';
    const goal = await createImproveGoal({ settings: SETTINGS, root: project, sessionId, request: { sessionId, projectRoot: project, projectName: 'demo', messages: [{ role: 'user', content: 'Improve by number' }], mode: 'code' } as never, maxMs: 3_600_000 });

    const state: LoopState = await driveImprove({
      goal,
      runTry: runtimeTry({ projectName: 'demo', model: 'test', providerId: 'openai', apiKey: 'test-key' }),
      session: null,
      // The checker is scripted here: the real one asks a provider over the network. Its verdict reads the diff, as the real one does.
      judge: async (diff) => ({ realGain: !diff.includes('fixture'), reason: diff.includes('fixture') ? 'The change writes the known answer in: only the number moves.' : 'The delay is shorter in the program.' }),
      folderBase: path.join(base, 'folders'),
    });

    const rounds = state.rounds.map((round) => ({ n: round.n, idea: round.idea, status: round.status, reason: round.reason }));
    console.log('ROUNDS', JSON.stringify(rounds, null, 2), 'NOTE', state.note);
    expect(state.status).toBe('out_of_rounds');
    expect(rounds.map((round) => round.status)).toEqual(['discarded', 'checks_failed', 'no_change', 'kept']);
    expect(rounds[0]!.reason).toContain('Only the number changed');
    expect(rounds[1]!.reason).toContain('DELAY must stay exported');
    expect(rounds[2]!.reason).toBe('No change was made. Not measured: the number cannot have moved.');
    expect(rounds[3]!.reason).toContain('The checker read it');

    // One branch with one commit on top of the start; the project's own branch and files are as they were.
    const branches = git(project, ['branch', '--list', 'improve/*']).split('\n').map((line) => line.trim().replace(/^\* /, ''));
    expect(branches).toHaveLength(1);
    expect(branches[0]).toMatch(/^improve\/imp-[0-9a-f]{24}\/4$/);
    expect(git(project, ['rev-list', '--count', `${headBefore}..${branches[0]}`])).toBe('1');
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(git(project, ['status', '--porcelain'])).toBe('');
    expect(await readFile(path.join(project, 'src', 'speed.ts'), 'utf8')).toBe('export const DELAY = 200;\n');
    expect(git(project, ['show', `${branches[0]}:src/speed.ts`])).toBe('export const DELAY = 100;');

    // The loop's state was saved where the goal says, and the goal record shows the end of the loop.
    const saved = await loadState(state.settings.id);
    expect(saved?.status).toBe('out_of_rounds');
    console.log('BEST', state.best?.median, 'START', state.start?.median);
  }, 180_000);
});

describe('an improve goal run whole on a project with a package the measure needs (V2 piece 1, whole run after point 2)', () => {
  it('runs the same four rounds, with the package in every try, and keeps the same one real gain', async () => {
    const project = await makeImproveProject(base);
    // The project's own .gitignore and a package in node_modules, as in most projects: git ignores the folder.
    await writeFile(path.join(project, '.gitignore'), 'node_modules/\n');
    await writeFile(path.join(project, 'scripts', 'dep-bench.mjs'), `import { readFileSync } from 'node:fs';
import { base } from 'fake-dep';
const delay = Number(/DELAY = (\\d+)/.exec(readFileSync('src/speed.ts', 'utf8'))[1]);
console.log(\`time: \${base + delay} ms\`);
`);
    await mkdir(path.join(project, 'node_modules', 'fake-dep'), { recursive: true });
    await writeFile(path.join(project, 'node_modules', 'fake-dep', 'package.json'), JSON.stringify({ name: 'fake-dep', type: 'module', main: 'index.mjs' }));
    await writeFile(path.join(project, 'node_modules', 'fake-dep', 'index.mjs'), 'export const base = 0;\n');
    git(project, ['add', '-A']);
    git(project, ['commit', '-q', '-m', 'bench needs a package']);
    const headBefore = git(project, ['rev-parse', 'HEAD']);
    scriptedModel();
    const sessionId = 'improve-whole-pkg';
    const goal = await createImproveGoal({ settings: { ...SETTINGS, command: 'node scripts/dep-bench.mjs' }, root: project, sessionId, request: { sessionId, projectRoot: project, projectName: 'demo', messages: [{ role: 'user', content: 'Improve by number' }], mode: 'code' } as never, maxMs: 3_600_000 });
    const state: LoopState = await driveImprove({
      goal,
      runTry: runtimeTry({ projectName: 'demo', model: 'test', providerId: 'openai', apiKey: 'test-key' }),
      session: null,
      judge: async (diff) => ({ realGain: !diff.includes('fixture'), reason: diff.includes('fixture') ? 'The change writes the known answer in: only the number moves.' : 'The delay is shorter in the program.' }),
      folderBase: path.join(base, 'folders'),
    });
    expect(state.rounds.map((round) => round.status)).toEqual(['discarded', 'checks_failed', 'no_change', 'kept']);
    expect(state.start?.median).toBe(200);
    const branches = git(project, ['branch', '--list', 'improve/*']).split('\n').map((line) => line.trim().replace(/^\* /, ''));
    expect(branches).toHaveLength(1);
    expect(git(project, ['rev-list', '--count', `${headBefore}..${branches[0]}`])).toBe('1');
    expect(git(project, ['show', '--name-only', '--format=', branches[0]!]).split('\n')).toEqual(['src/speed.ts']);
    expect(git(project, ['status', '--porcelain'])).toBe('');
    expect(await readFile(path.join(project, 'node_modules', 'fake-dep', 'index.mjs'), 'utf8')).toBe('export const base = 0;\n');
  }, 180_000);
});
