import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ImplementationContract } from '@/lib/code-space/core';
import { createImplementationContract } from '../implementationContract';
import { MAX_COMPLETION_HOLDS, WorkTracker } from '../workTracker';
import type { ToolExecutionResult } from '../tools/context';

const PLAN = '## Acceptance\n- The parser accepts empty input.\n- The suite is green.';
const ok = (command?: string): ToolExecutionResult => ({ content: 'ok', command, exitCode: command ? 0 : undefined });
const failed = (command: string, exitCode = 1): ToolExecutionResult => ({ content: 'boom', isError: true, command, exitCode });
const edit = (tracker: WorkTracker, file: string) => tracker.observe('edit_file', { edits: [{ path: file }] }, ok(), [file]);
const run = (tracker: WorkTracker, command: string, result = ok(command)) => tracker.observe('run_command', { command }, result, []);

function fresh(plan = PLAN, prompt = 'Fix the parser'): ImplementationContract {
  return createImplementationContract(prompt, plan);
}

describe('WorkTracker: requirements and evidence', () => {
  it('marks a requirement met only with a command that exited 0 after the last edit', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    run(tracker, 'npm test');
    edit(tracker, 'src/parser.ts');
    const stale = tracker.mark({ id: 'R2', status: 'met', evidence: [{ command: 'npm test' }] });
    expect(stale).toMatchObject({ ok: false });
    expect(stale.ok === false && stale.error).toMatch(/has not run since the last edit/);

    run(tracker, 'npm test');
    const marked = tracker.mark({ id: 'R2', status: 'met', evidence: [{ command: '  npm   test ' }] });
    expect(marked).toMatchObject({ ok: true });
    expect(tracker.contract.requirements[1]).toMatchObject({ status: 'met', evidence: [{ kind: 'command', command: 'npm test' }] });
  });

  it('refuses a command whose latest run failed, and names the exit code', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    run(tracker, 'npm test', failed('npm test', 2));
    const result = tracker.mark({ id: 'R1', status: 'met', evidence: [{ command: 'npm test' }] });
    expect(result.ok === false && result.error).toMatch(/exited 2, not 0/);
    expect(tracker.contract.requirements[0]?.status).toBe('open');
  });

  it('accepts a file the run changed, and refuses one it did not', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    edit(tracker, 'src/parser.ts');
    expect(tracker.mark({ id: 'R1', status: 'met', evidence: [{ file: './src/parser.ts' }] })).toMatchObject({ ok: true });
    const refused = tracker.mark({ id: 'R2', status: 'met', evidence: [{ file: 'docs/readme.md' }] });
    expect(refused.ok === false && refused.error).toMatch(/docs\/readme\.md is not a file this run changed/);
  });

  it('accepts a browser check of the url, only when it came after the last edit', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    tracker.observe('browser_preview_check', { url: 'http://localhost:3000/' }, ok(), []);
    edit(tracker, 'src/page.tsx');
    expect(tracker.mark({ id: 'R1', status: 'met', evidence: [{ browser: 'http://localhost:3000/' }] })).toMatchObject({ ok: false });
    tracker.observe('browser_preview_check', { url: 'http://localhost:3000/' }, ok(), []);
    expect(tracker.mark({ id: 'R1', status: 'met', evidence: [{ browser: 'http://localhost:3000/' }] })).toMatchObject({ ok: true });
  });

  it('takes one citation sent without its list, and checks it the same way', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    edit(tracker, 'src/parser.ts');
    expect(tracker.mark({ id: 'R1', status: 'met', evidence: { file: './src/parser.ts' } })).toMatchObject({ ok: true });
    const refused = tracker.mark({ id: 'R2', status: 'met', evidence: { file: 'docs/readme.md' } });
    expect(refused.ok === false && refused.error).toMatch(/docs\/readme\.md is not a file this run changed/);
  });

  it('needs evidence to mark met, and a reason to mark not applicable', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    expect(tracker.mark({ id: 'R1', status: 'met' })).toMatchObject({ ok: false });
    expect(tracker.mark({ id: 'R1', status: 'not_applicable' })).toMatchObject({ ok: false });
    expect(tracker.mark({ id: 'R1', status: 'not_applicable', reason: 'The parser has no empty-input path.' })).toMatchObject({ ok: true });
    expect(tracker.contract.requirements[0]).toMatchObject({ status: 'not_applicable', reason: 'The parser has no empty-input path.' });
    expect(tracker.mark({ id: 'R9', status: 'met', evidence: [{ file: 'a.ts' }] })).toMatchObject({ ok: false });
  });
});

describe('WorkTracker: completion holds', () => {
  it('holds a completion while requirements are open, twice at most, then leaves them as blockers', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    const first = tracker.completionHold(true);
    expect(first).toMatch(/R1: The parser accepts empty input\./);
    expect(tracker.completionHold(true)).toMatch(/still open/);
    expect(tracker.completionHold(true)).toBeNull();
    expect(MAX_COMPLETION_HOLDS).toBe(2);
    expect(tracker.blockers()).toEqual([
      'Still open at completion: R1: The parser accepts empty input.',
      'Still open at completion: R2: The suite is green.',
    ]);
  });

  it('asks once for the work to be declared, and does not hold an unsuccessful completion', async () => {
    const none = await WorkTracker.open(null, 's', createImplementationContract('Rename a variable'));
    expect(none.completionHold(true)).toBeNull();
    edit(none, 'README.md');
    expect(none.completionHold(true)).toBeNull();
    edit(none, 'src/a.ts');
    expect(none.completionHold(true)).toMatch(/declare the work first/);
    expect(none.completionHold(true)).toBeNull();
    expect(none.blockers()).toEqual([]);
    const tracker = await WorkTracker.open(null, 's', fresh());
    expect(tracker.completionHold(false)).toBeNull();
  });
});

describe('WorkTracker: declare_work', () => {
  it('adds declared requirements only when the plan has no Acceptance section, numbered on from there', async () => {
    const plain = await WorkTracker.open(null, 's', createImplementationContract('Rename it'));
    plain.declare({ kind: 'feature', requirements: ['Adds the flag', 'Documents the flag'] });
    expect(plain.contract.requirements.map((item) => [item.id, item.source])).toEqual([['R1', 'declared'], ['R2', 'declared']]);

    const planned = await WorkTracker.open(null, 's', fresh());
    const note = planned.declare({ requirements: ['Something else'] });
    expect(planned.contract.requirements).toHaveLength(2);
    expect(note).toMatch(/Acceptance section already lists the requirements/);
  });

  it('records the kind and says what a bug fix still needs', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    expect(tracker.declare({ kind: 'bug_fix' })).toMatch(/name the command that reproduces it/);
    expect(tracker.declare({ kind: 'nonsense' })).toMatch(/kind must be one of/);
    expect(tracker.contract.taskKind).toBe('bug_fix');
  });
});

describe('WorkTracker: bug-fix reproduction gate', () => {
  it('holds the first source edit once, then lets the same edit through', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    tracker.declare({ kind: 'bug_fix', reproduce: 'npm test -- parser' });
    const hold = tracker.editHold('edit_file', ['src/parser.ts']);
    expect(hold).toMatch(/Run `npm test -- parser` and let it fail/);
    expect(tracker.editHold('edit_file', ['src/parser.ts'])).toBeNull();
  });

  it('lets the edit through once the reproduction has failed, and never holds a test-only edit', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    tracker.declare({ kind: 'bug_fix', reproduce: 'npm test -- parser' });
    expect(tracker.editHold('edit_file', ['tests/parser.test.ts'])).toBeNull();
    run(tracker, 'npm test -- parser', failed('npm test -- parser'));
    expect(tracker.editHold('edit_file', ['src/parser.ts'])).toBeNull();
  });

  it('accepts a stated reason in place of a reproduction, and shows it in the summary', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    tracker.declare({ kind: 'bug_fix', notReproducedBecause: 'The report has no steps and no failing input.' });
    expect(tracker.editHold('edit_file', ['src/parser.ts'])).toBeNull();
    expect(tracker.summaryNote()).toBe('Not reproduced before the fix: The report has no steps and no failing input.');
  });

  it('holds a completion until the reproduction passes after the last edit', async () => {
    const tracker = await WorkTracker.open(null, 's', createImplementationContract('Fix the crash'));
    tracker.declare({ kind: 'bug_fix', reproduce: 'npm test -- crash' });
    run(tracker, 'npm test -- crash', failed('npm test -- crash'));
    edit(tracker, 'src/crash.ts');
    expect(tracker.completionHold(true)).toMatch(/has to exit 0 after the last edit/);
    run(tracker, 'npm test -- crash', failed('npm test -- crash'));
    expect(tracker.completionHold(true)).toMatch(/has to exit 0/);
    run(tracker, 'npm test -- crash');
    expect(tracker.completionHold(true)).toBeNull();
  });

  it('holds the first change to existing code once until the work is declared, and lets a new file or a test through', async () => {
    const tracker = await WorkTracker.open(null, 's', createImplementationContract('Fix it'));
    expect(tracker.editHold('create_files', ['src/new.ts'])).toBeNull();
    expect(tracker.editHold('edit_file', ['tests/a.test.ts'])).toBeNull();
    expect(tracker.editHold('edit_file', ['src/a.ts'])).toMatch(/declare the work first/);
    expect(tracker.editHold('edit_file', ['src/a.ts'])).toBeNull();
    edit(tracker, 'src/a.ts');
    expect(tracker.completionHold(true)).toBeNull();
  });

  it('does not ask a proposal to show a bug is fixed, because nothing is on disk yet', async () => {
    const tracker = await WorkTracker.open(null, 's', createImplementationContract('Fix it'));
    tracker.declare({ kind: 'bug_fix', reproduce: 'npm test' });
    edit(tracker, 'src/a.ts');
    expect(tracker.completionHold(true, true)).toBeNull();
    expect(tracker.completionHold(true)).toMatch(/has to exit 0/);
  });
});

describe('WorkTracker: restart', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'work-tracker-'));
    process.env.CODOPTIC_STATE_DIR = root;
  });
  afterEach(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(root, { recursive: true, force: true });
  });

  it('picks up what was met and proven when the same unfinished request starts again', async () => {
    const first = await WorkTracker.open(root, 'session-r', fresh());
    run(first, 'npm test');
    first.mark({ id: 'R2', status: 'met', evidence: [{ command: 'npm test' }] });
    await first.flush();

    const again = await WorkTracker.open(root, 'session-r', fresh());
    expect(again.contract.requirements.map((item) => [item.id, item.status])).toEqual([['R1', 'open'], ['R2', 'met']]);
  });

  it('starts fresh after a finished run, or for a different plan', async () => {
    const first = await WorkTracker.open(root, 'session-f', fresh());
    run(first, 'npm test');
    first.mark({ id: 'R2', status: 'met', evidence: [{ command: 'npm test' }] });
    first.markCompleted();
    await first.flush();
    const after = await WorkTracker.open(root, 'session-f', fresh());
    expect(after.contract.requirements.every((item) => item.status === 'open')).toBe(true);

    const planned = await WorkTracker.open(root, 'session-p', fresh());
    run(planned, 'npm test');
    planned.mark({ id: 'R2', status: 'met', evidence: [{ command: 'npm test' }] });
    await planned.flush();
    const changedPlan = await WorkTracker.open(root, 'session-p', fresh('## Acceptance\n- Something else.'));
    expect(changedPlan.contract.requirements).toEqual([expect.objectContaining({ id: 'R1', status: 'open' })]);
  });
});

it('takes "npm test" as proof when it ran as "cd <project> && npm test", but not from another folder (re-bench lean-writer-1)', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-root-'));
  try {
    const tracker = await WorkTracker.open(root, 's', fresh());
    run(tracker, `cd ${root}/client && npm test`);
    expect(tracker.mark({ id: 'R2', status: 'met', evidence: [{ command: 'npm test' }] })).toMatchObject({ ok: false });
    run(tracker, `cd ${root} && npm test`);
    expect(tracker.mark({ id: 'R2', status: 'met', evidence: [{ command: 'npm test' }] })).toMatchObject({ ok: true });
    await tracker.flush();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
