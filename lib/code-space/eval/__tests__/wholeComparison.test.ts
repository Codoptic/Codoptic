import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { setLiveTurnForTests } from '@/lib/agent/providers';
import { compareCodeSpaceItem } from '../compareItem';
import { listRunRecords } from '../../runtime/runIndex';
import { deliveryNeeds } from '../../runtime/delivery/needs';
import { readdirSync, existsSync } from 'node:fs';
import type { EvalCase } from '../caseStore';
import { runtimeAttempt } from '../runAttempt';

// One whole comparison through the real path: compareCodeSpaceItem, runtimeAttempt, the real agent runtime and its tools, in a
// throwaway copy of a git project. Only the model is scripted. Two versions of one skill, three examples, five runs each: 30 runs.
// The baseline does not ask for the tests; the candidate does, so only the candidate's runs can pass the "tool used" example.

const PROJECT_FILES: Record<string, string> = {
  'src.ts': 'export const answer = 1;\n',
  'package.json': JSON.stringify({ name: 'demo', private: true, scripts: { test: 'node check.js' } }, null, 2),
  'check.js': [
    "const fs = require('fs');",
    "const source = fs.readFileSync('src.ts', 'utf8');",
    "if (!source.includes('answer = 42')) { console.error('answer is not 42'); process.exit(1); }",
    "console.log('check passed');",
    '',
  ].join('\n'),
};

const BASELINE = 'Fix the answer in src.ts.';
const CANDIDATE = 'Fix the answer in src.ts. Run the tests before you answer.';
const TESTS_LINE = 'Run the tests before you answer';

let state = '';
let project = '';
let home = '';
const previous = process.env.CODOPTIC_STATE_DIR;
const previousHome = process.env.HOME;
beforeAll(() => {
  // Temporary folders inside the repository: the runtime refuses the system temporary folder for projects.
  state = mkdtempSync(path.join(process.cwd(), '.tmp-whole-state-'));
  project = mkdtempSync(path.join(process.cwd(), '.tmp-whole-project-'));
  // The copies folder is under the home folder: a temporary home keeps the test from touching the person's cache.
  home = mkdtempSync(path.join(process.cwd(), '.tmp-whole-home-'));
  process.env.HOME = home;
  process.env.CODOPTIC_STATE_DIR = state;
  for (const [name, text] of Object.entries(PROJECT_FILES)) writeFileSync(path.join(project, name), text, 'utf8');
  // The comparison copies the project's last commit, so the project must be a repository with one.
  const git = (args: string[]) => spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: project, encoding: 'utf8' });
  git(['init', '-q']);
  git(['add', '.']);
  git(['commit', '-q', '-m', 'start']);
});
afterAll(() => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  rmSync(state, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

/** The scripted model. Step = how many turns with tool calls this run has already made. */
function scripted(messages: ChatMessage[]): AssistantTurn {
  const step = messages.filter((m) => m.role === 'assistant' && (m.toolCalls?.length ?? 0) > 0).length;
  const wantsTests = messages.some((m) => m.content.includes(TESTS_LINE));
  if (step === 0) return turn({ text: 'Reading src.ts.', toolCalls: [{ id: 'r0', name: 'read_file', input: { path: 'src.ts' } }] });
  if (step === 1) {
    return turn({ text: 'Changing the value.', toolCalls: [{ id: 'e1', name: 'edit_file', input: { edits: [{ path: 'src.ts', search: 'export const answer = 1;', replace: 'export const answer = 42;', reason: 'Set answer to 42.' }] } }] });
  }
  if (wantsTests && step === 2) return turn({ text: 'Running the tests.', toolCalls: [{ id: 't2', name: 'run_command', input: { command: 'npm', args: ['test'], reason: 'Check answer is 42.' } }] });
  return turn({ text: 'Set answer to 42.', stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Set answer to 42.' } }] });
}

/** The plan the scripted model follows. A test may replace it for its own run, and puts the default back afterwards. */
let plan: (messages: ChatMessage[]) => AssistantTurn = scripted;
setLiveTurnForTests(async function* (_session, messages) {
  const next = plan(messages);
  if (next.text) yield { type: 'text_delta', delta: next.text };
  yield { type: 'final', turn: next };
});
afterEach(() => { plan = scripted; });

const caseOf = (id: string, input: string, checks: EvalCase['checks'], expected: string): EvalCase => ({ id, item: 'skill:fix', input, expected, checks, savedAt: 1, expectedFromRun: false });

describe('one whole comparison through the real runtime, scripted model', () => {
  it('runs 30 runs, gives a verdict with counts, and leaves the project untouched', async () => {
    const cases = [
      caseOf('c1', 'Make answer 42 in src.ts.', [{ kind: 'contains', text: '42' }], 'Answer says 42.'),
      caseOf('c2', 'Make answer 42 and check it.', [{ kind: 'toolUsed', tool: 'run_command' }], 'Runs the check.'),
      caseOf('c3', 'Fix src.ts and tell me.', [{ kind: 'contains', text: 'Set answer' }], 'Says what it set.'),
    ];
    const model = { providerId: 'openai' as const, model: 'scripted', apiKey: 'test-key' };
    const started = Date.now();
    const out = await compareCodeSpaceItem({
      itemId: 'code-space:skill:fix',
      projectRoot: project,
      cases,
      baseline: { label: 'Now', text: BASELINE },
      candidate: { label: 'Changed', text: CANDIDATE },
      runs: 5,
      attempt: runtimeAttempt(model, { kind: 'skill', name: 'fix' }),
      judge: async () => null,
      sleep: async () => undefined,
    });
    if (process.env.WHOLE_COMPARE_EVIDENCE) {
      writeFileSync(process.env.WHOLE_COMPARE_EVIDENCE, JSON.stringify({ seconds: (Date.now() - started) / 1000, runsPlanned: out.runsPlanned, runsFinished: out.runsFinished, stopped: out.stopped, headline: out.verdict.headline, examples: out.verdict.examples }, null, 2));
    }
    expect(out.runsPlanned).toBe(30);
    expect(out.runsFinished).toBe(30);
    expect(out.stopped).toBe(false);
    expect(out.verdict.headline).toBe('Better: 15 of 15 runs passed, 10 of 15 before.');
    const byId = Object.fromEntries(out.verdict.examples.map((row) => [row.id, row]));
    expect(byId.c2).toMatchObject({ status: 'better', baselinePass: 0, baselineRuns: 5, candidatePass: 5, candidateRuns: 5 });
    expect(byId.c1).toMatchObject({ status: 'same', baselinePass: 5, candidatePass: 5 });
    expect(byId.c3).toMatchObject({ status: 'same', baselinePass: 5, candidatePass: 5 });
    expect(readFileSync(path.join(project, 'src.ts'), 'utf8')).toBe('export const answer = 1;\n');
    expect(spawnSync('git', ['status', '--porcelain'], { cwd: project, encoding: 'utf8' }).stdout).toBe('');
  }, 600_000);
});

describe('one whole comparison, stopped in the middle', () => {
  it('Stop keeps the runs that finished, counts no unfinished run, and leaves the project untouched', async () => {
    const cases = [caseOf('c1', 'Make answer 42 in src.ts.', [{ kind: 'contains', text: '42' }], 'Answer says 42.')];
    const model = { providerId: 'openai' as const, model: 'scripted', apiKey: 'test-key' };
    const controller = new AbortController();
    const real = runtimeAttempt(model, { kind: 'skill', name: 'fix' });
    let started = 0;
    const out = await compareCodeSpaceItem({
      itemId: 'code-space:skill:fix-stop',
      projectRoot: project,
      cases,
      baseline: { label: 'Now', text: BASELINE },
      candidate: { label: 'Changed', text: CANDIDATE },
      runs: 5,
      signal: controller.signal,
      attempt: async (args) => {
        started += 1;
        // The person presses Stop while the third run is going: that run is not counted.
        if (started === 3) controller.abort();
        return real(args);
      },
      judge: async () => null,
      sleep: async () => undefined,
    });
    expect(out.stopped).toBe(true);
    expect(out.runsFinished).toBeLessThan(10);
    expect(out.runsFinished).toBeGreaterThan(0);
    expect(out.verdict.examples.every((row) => row.baselineRuns + row.candidateRuns <= 10)).toBe(true);
    expect(readFileSync(path.join(project, 'src.ts'), 'utf8')).toBe('export const answer = 1;\n');
  }, 600_000);
});

// A copy's folder and the run records and needs a person reads: none of them may show a comparison.
const copiesFolder = () => path.join(home, '.cache', 'codoptic', 'comparisons');
const copiesLeft = () => (existsSync(copiesFolder()) ? readdirSync(copiesFolder()) : []);
const hiddenFromPerson = async () => {
  const runs = await listRunRecords(() => false, 500);
  const shown = runs.filter((run) => !run.comparisonId);
  const needs = await deliveryNeeds();
  return { comparisonRuns: runs.length - shown.length, shownRuns: shown.length, needs: needs.length };
};

/** Creates a new file: the agent makes notes.md in its copy, then finishes. Nothing else is asked. */
function makesFile(messages: ChatMessage[]): AssistantTurn {
  const step = messages.filter((m) => m.role === 'assistant' && (m.toolCalls?.length ?? 0) > 0).length;
  if (step === 0) return turn({ text: 'Writing the notes.', toolCalls: [{ id: 'cf0', name: 'create_files', input: { files: [{ path: 'notes.md', content: 'answer is 42\n' }] } }] });
  return turn({ text: 'Wrote notes.md.', stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote notes.md.' } }] });
}

describe('a comparison in which the agent makes a new file', () => {
  it('runs 30 runs, the file is only in the copies, and the project and the person see nothing', async () => {
    plan = makesFile;
    const cases = [
      caseOf('n1', 'Write the notes.', [{ kind: 'toolUsed', tool: 'create_files' }], 'Makes notes.md.'),
      caseOf('n2', 'Write the notes again.', [{ kind: 'toolUsed', tool: 'create_files' }], 'Makes notes.md.'),
      caseOf('n3', 'Note the answer.', [{ kind: 'contains', text: 'Wrote notes' }], 'Says it wrote the notes.'),
    ];
    const model = { providerId: 'openai' as const, model: 'scripted', apiKey: 'test-key' };
    // The run index is shared by this file's tests, so the count is taken before and after this comparison.
    const before = (await hiddenFromPerson()).comparisonRuns;
    const out = await compareCodeSpaceItem({
      itemId: 'code-space:skill:notes',
      projectRoot: project,
      cases,
      baseline: { label: 'Now', text: 'Write notes.md.' },
      candidate: { label: 'Changed', text: 'Write notes.md. Keep it short.' },
      runs: 5,
      attempt: runtimeAttempt(model, { kind: 'skill', name: 'notes' }),
      judge: async () => null,
      sleep: async () => undefined,
    });
    expect(out.runsPlanned).toBe(30);
    expect(out.runsFinished).toBe(30);
    expect(out.verdict.headline).toBe("Can't tell: the whole set shows no difference that is proven.");
    expect(out.verdict.examples.every((row) => row.baselinePass === 5 && row.candidatePass === 5)).toBe(true);
    expect(existsSync(path.join(project, 'notes.md'))).toBe(false);
    expect(spawnSync('git', ['status', '--porcelain'], { cwd: project, encoding: 'utf8' }).stdout).toBe('');
    expect(copiesLeft()).toEqual([]);
    expect(await hiddenFromPerson()).toEqual({ comparisonRuns: before + 30, shownRuns: 0, needs: 0 });
  }, 600_000);
});

describe('a comparison whose process stops in the middle', () => {
  it('the next start removes the copy the stopped process left, and the job reads as stopped with its finished runs', async () => {
    // What a killed process leaves on disk: a copy recorded in the ledger, and a job still marked running with two runs done.
    const { recordCopy } = await import('../copyLedger');
    const { writeJob } = await import('../jobs');
    const { mkdirSync } = await import('node:fs');
    const left = path.join(copiesFolder(), 'copy-killed');
    mkdirSync(left, { recursive: true });
    writeFileSync(path.join(left, 'half.txt'), 'half written', 'utf8');
    await recordCopy({ kind: 'folder', path: left });
    await writeJob({ compareId: 'killedjob1', item: 'skill:fix', state: 'running', runsFinished: 2, runsPlanned: 30, startedAt: 1, updatedAt: 2 });
    // The next start: a fresh copy of the modules, with no live work in this process.
    vi.resetModules();
    const fresh = await import('../copyLedger');
    const freshJobs = await import('../jobs');
    expect(await fresh.sweepLeftCopiesOnce()).toBe(1);
    expect(existsSync(left)).toBe(false);
    expect(await fresh.sweepLeftCopiesOnce()).toBe(0);
    const job = await freshJobs.readJob('killedjob1', new Set());
    expect(job).toMatchObject({ state: 'stopped', runsFinished: 2, runsPlanned: 30 });
    expect(job?.error).toMatch(/server stopped/);
    expect(copiesLeft()).toEqual([]);
  });
});
