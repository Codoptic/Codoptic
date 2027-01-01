import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { setLiveTurnForTests } from '@/lib/agent/providers';
import { compareCodeSpaceItem } from '../compareItem';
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
const previous = process.env.CODOPTIC_STATE_DIR;
beforeAll(() => {
  // Temporary folders inside the repository: the runtime refuses the system temporary folder for projects.
  state = mkdtempSync(path.join(process.cwd(), '.tmp-whole-state-'));
  project = mkdtempSync(path.join(process.cwd(), '.tmp-whole-project-'));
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
  rmSync(state, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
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

setLiveTurnForTests(async function* (_session, messages) {
  const next = scripted(messages);
  if (next.text) yield { type: 'text_delta', delta: next.text };
  yield { type: 'final', turn: next };
});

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
