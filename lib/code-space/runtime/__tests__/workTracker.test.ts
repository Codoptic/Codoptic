import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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

  it('counts files the person kept after review as changed by this request, without asking again for the work to be declared', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    run(tracker, 'npm test');
    expect(tracker.mark({ id: 'R1', status: 'met', evidence: [{ file: 'src/parser.ts' }] })).toMatchObject({ ok: false });
    tracker.noteKept(['src/parser.ts']);
    expect(tracker.completionHold(true) ?? '').not.toContain('declare the work first');
    // The check from before they were written proves nothing about them.
    expect(tracker.mark({ id: 'R2', status: 'met', evidence: [{ command: 'npm test' }] })).toMatchObject({ ok: false });
    run(tracker, 'npm test');
    expect(tracker.mark({ id: 'R1', status: 'met', evidence: [{ file: 'src/parser.ts' }, { command: 'npm test' }] })).toMatchObject({ ok: true });
  });

  it('is not met while a file it names does not exist, whatever else was changed', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'named-file-'));
    try {
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: root });
      await mkdir(path.join(root, 'test'));
      await mkdir(path.join(root, 'src'));
      await writeFile(path.join(root, 'test/text.test.js'), 'x');
      await writeFile(path.join(root, 'src/old.js'), 'x');
      git('init', '-q');
      git('add', '.');
      git('commit', '-qm', 'start');
      await rm(path.join(root, 'src/old.js'));
      const plan = '## Acceptance\n- Add a test in test/title.test.js\n- Remove src/old.js\n- Follow https://example.com/docs/guide.html and docs/*.md';
      const tracker = await WorkTracker.open(root, 'named', fresh(plan));
      edit(tracker, 'test/text.test.js');
      const mark = (id: string) => tracker.mark({ id, status: 'met', evidence: [{ file: 'test/text.test.js' }] });
      const refused = mark('R1');
      expect(refused.ok === false && refused.error).toMatch(/names test\/title\.test\.js, and there is no such file/);
      expect(mark('R2').ok).toBe(true);
      expect(mark('R3').ok).toBe(true);
      await writeFile(path.join(root, 'test/title.test.js'), 'x');
      expect(mark('R1').ok).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('is not met by passing tests while the README it asks for was never written, and the closing words are checked too', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'missing-readme-'));
    try {
      const plan = '## Acceptance\n- README.md documents each function\n- Runs on Node.js with package.json left alone\n- The suite is green';
      const tracker = await WorkTracker.open(root, 'readme', fresh(plan));
      edit(tracker, 'lib/slug.js');
      run(tracker, 'npm test');
      const mark = (id: string, more = {}) => tracker.mark({ id, status: 'met', evidence: [{ command: 'npm test' }], ...more });
      const refused = mark('R1');
      expect(refused.ok === false && refused.error).toMatch(/names README\.md, and there is no such file/);
      // A product name is no file, and nothing is demanded of a file the words only mention.
      expect(mark('R2').ok).toBe(true);
      const listed = mark('R3', { files: ['README.md'] });
      expect(listed.ok === false && listed.error).toMatch(/There is no README\.md in the project/);
      expect(mark('R3').ok).toBe(true);
      tracker.mark({ id: 'R1', status: 'unchecked', reason: 'left for later' });
      expect(tracker.completionHold(true, false, 'Created README.md with one example each. npm test passes.')).toMatch(/says README\.md was written, and there is no such file/);
      await writeFile(path.join(root, 'README.md'), '# x');
      expect(tracker.completionHold(true, false, 'Created README.md with one example each.')).toBeNull();
      expect(mark('R1').ok).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('asks for nothing when the closing words name no file as written', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'near-empty-'));
    try {
      const tracker = await WorkTracker.open(root, 'small', fresh('## Acceptance\n- The button is blue'));
      edit(tracker, 'src/button.css');
      run(tracker, 'npm test');
      tracker.mark({ id: 'R1', status: 'met', evidence: [{ command: 'npm test' }] });
      for (const summary of ['', 'Made the button blue. README.md was not changed.', 'I have not created a README.md.', "I didn't add docs/guide.md, and you could have added notes.md later.", 'Added support for Node.js and Next.js.', 'Removed old.md. The docs do not mention it.']) expect(tracker.completionHold(true, false, summary)).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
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
  it('reads a list sent as one text, a line each', async () => {
    const tracker = await WorkTracker.open(null, 's', createImplementationContract('Rename it'));
    tracker.declare({ requirements: '- Adds the flag\n2. Documents the flag\n\n3 files stay as they are' });
    expect(tracker.contract.requirements.map((item) => item.text)).toEqual(['Adds the flag', 'Documents the flag', '3 files stay as they are']);
  });

  it('adds declared requirements only when the plan has no Acceptance section, numbered on from there', async () => {
    const plain = await WorkTracker.open(null, 's', createImplementationContract('Rename it'));
    plain.declare({ kind: 'feature', requirements: ['Adds the flag', 'Documents the flag'] });
    expect(plain.contract.requirements.map((item) => [item.id, item.source])).toEqual([['R1', 'declared'], ['R2', 'declared']]);

    const planned = await WorkTracker.open(null, 's', fresh());
    const numbered = await WorkTracker.open(null, 's', createImplementationContract('Rename it'));
    numbered.declare({ kind: 'feature', requirements: ['R1: Adds the flag', '2. Documents the flag', '3 files stay as they are'] });
    expect(numbered.contract.requirements.map((item) => item.text)).toEqual(['Adds the flag', 'Documents the flag', '3 files stay as they are']);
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

  // Asked "Hi! What can you help me with here?", a free model read the project, saw a bug, and was told here to declare "each separate
  // thing the request asks for". It declared the bug fix nobody had asked for and changed the file, on every try (31 Dec 2026).
  it('shows the message at the first edit, and the way out when it asks for no change', async () => {
    const tracker = await WorkTracker.open(null, 's', createImplementationContract('Hi! What can you help me with here?'));
    const hold = tracker.editHold('edit_file', ['src/a.ts'], 'Hi! What can you help me with here?') ?? '';
    expect(hold).toContain('"Hi! What can you help me with here?"');
    expect(hold).toMatch(/asks for no change to the files, do not edit: call attempt_completion with the answer, and name what you noticed/);
    expect(hold).toMatch(/declare_work/);
    expect(tracker.editHold('edit_file', ['src/a.ts'], 'Hi! What can you help me with here?')).toBeNull();
  });

  it('asks for a reproduction that fails by its exit code, because a print passes whatever it shows', async () => {
    const tracker = await WorkTracker.open(null, 's', createImplementationContract('Fix it'));
    expect(tracker.editHold('edit_file', ['src/a.ts'])).toMatch(/exits non-zero while the bug is there/);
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

describe('what a command line proves (41 live probes: 150 of 272 marks refused over how the command was written)', () => {
  const cite = async (ran: string, cited: string, exitCode = 0) => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    edit(tracker, 'src/parser.ts');
    run(tracker, ran, { content: '', command: ran, exitCode });
    const result = tracker.mark({ id: 'R2', status: 'met', evidence: { command: cited } });
    return result.ok ? 'met' : result.error;
  };

  it('takes the command that ran, however its output was sent', async () => {
    for (const [ran, cited] of [
      ['npm test 2>&1', 'npm test'], ['npm run test 2>&1', 'npm test'], ['npm test > /tmp/out 2>&1', 'npm run test'],
      ['npm run lint && npm test', 'npm run lint'], ['npm run lint; npm test', 'npm test'], ['cat a.txt | node check.mjs', 'node check.mjs'],
      ['cd packages/api && npm test 2>&1', 'cd packages/api && npm test'], ['node r.mjs x.csv', 'node r.mjs x.csv  # default output'],
      [`node -e "import('./a.mjs')" 2>&1`, `node -e "import('./a.mjs')"`], ['npm run lint && npm test', 'npm run lint && npm run test 2>&1'],
    ] as const) expect([ran, await cite(ran, cited)]).toEqual([ran, 'met']);
  });

  it('never takes an exit code that is not the command\'s own', async () => {
    for (const ran of ['npm test; echo "EXIT:$?"', 'npm test; echo $?', 'npm test | tail -5', 'npm test || true', 'npm run lint; npm test | cat']) expect(await cite(ran, 'npm test')).toMatch(/does not say whether it passed/);
    expect(await cite('npm test 2>&1', 'npm test', 1)).toMatch(/exited 1, not 0/);
    expect(await cite('cd packages/api && npm test', 'npm test')).toMatch(/No run of `npm test`.*Shown to exit 0 since then: `cd packages\/api && npm test`/);
    expect(await cite('npm test -- --grep x', 'npm test')).toMatch(/No run of/);
    expect(await cite('if npm test; then echo ok; fi', 'npm test')).toMatch(/No run of/);
    expect(await cite('npm test &', 'npm test')).toMatch(/No run of/);
    expect(await cite('! npm test', 'npm test')).toMatch(/No run of/);
    expect(await cite('(npm test; true)', 'npm test')).not.toBe('met');
    expect(await cite('npm test\ntrue', 'npm test')).toMatch(/does not say whether it passed/);
  });

  it('closes several requirements in one call, takes files as evidence, and counts what the validation tool ran', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    edit(tracker, 'src/parser.ts');
    expect(tracker.mark({ id: 'R1', status: 'met', reason: 'done', files: ['src/parser.ts'] })).toMatchObject({ ok: true });
    const report = JSON.stringify({ results: [{ kind: 'test', command: 'npm test', reason: 'script', status: 'passed', exitCode: 0, output: '"command": "npm run lint",\n"exitCode": 0' }, { kind: 'lint', command: 'npm run lint', reason: 'script', status: 'failed', exitCode: 2 }] }, null, 2);
    tracker.observe('run_validation_matrix', {}, { content: `[failed] python3 validate.py\n\n${report}`, isError: true, command: 'python3 validate.py' }, []);
    expect(tracker.mark({ id: 'R1, R2', status: 'met', evidence: [{ command: 'npm run test' }] })).toMatchObject({ ok: true });
    expect(tracker.contract.requirements.map((item) => item.status)).toEqual(['met', 'met']);
    expect(tracker.mark({ id: 'R1', status: 'met', evidence: [{ command: 'npm run lint' }] })).toMatchObject({ ok: false, error: expect.stringMatching(/exited 2/) });
  });

  it('reads an exit code the line printed for itself, keeps spaces inside quotes, and counts the validation tool by name', async () => {
    const tracker = await WorkTracker.open(null, 's', fresh());
    edit(tracker, 'src/parser.ts');
    const cites = (command: string) => { const result = tracker.mark({ id: 'R2', status: 'met', evidence: { command } }); return result.ok ? 'met' : result.error; };
    const ran = (command: string, content: string, exitCode = 0) => run(tracker, command, { content, command, exitCode });
    ran('npm run lint 2>&1; echo "LINT: $?"; npm test 2>&1; echo "TEST: $?"', '$ npm run lint 2>&1; echo "LINT: $?"\nLINT: 0\n1 failing\nTEST: 1\n');
    expect(cites('npm run lint')).toBe('met');
    expect(cites('npm test')).toMatch(/exited 1, not 0/);
    ran('npm test | tail -3; echo "EXIT: $?"', 'EXIT: 0\n');
    expect(cites('npm test')).toMatch(/does not say whether it passed/);
    ran('npm run build; echo "EXIT: $?"', 'EXIT: 0\nEXIT: 0\n');
    expect(cites('npm run build')).toMatch(/does not say whether it passed/);
    ran(`node -e "f('Hello   big world')"`, 'ok');
    expect(cites(`node -e "f('Hello   big world')"`)).toBe('met');
    expect(cites(`node -e "f('Hello big world')"`)).toMatch(/No run of/);
    tracker.observe('run_validation_matrix', {}, { content: '[passed] x', command: 'python3 x' }, []);
    expect(cites('run_validation_matrix')).toBe('met');
  });
});

describe('WorkTracker: a file alone proves only what is not source code (F1, F3)', () => {
  const feature = () => createImplementationContract('Add the guards', '## Acceptance\n- Guards reject bad input.');
  async function project(withCheck: boolean): Promise<string> {
    const root = await mkdtemp(path.join(os.tmpdir(), 'proof-'));
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'package.json'), JSON.stringify(withCheck ? { scripts: { test: 'vitest run' } } : { name: 'demo' }));
    return root;
  }

  it('refuses a source file as the only proof when the project has a check, and accepts a passing check after the edit', async () => {
    const root = await project(true);
    try {
      const tracker = await WorkTracker.open(root, 'f1-source', feature());
      edit(tracker, 'src/guards.ts');
      const refused = tracker.mark({ id: 'R1', status: 'met', files: ['src/guards.ts'] });
      expect(refused.ok).toBe(false);
      expect(refused.ok === false && refused.error).toMatch(/src\/guards\.ts is source code, and this project has a check that can run/);
      run(tracker, 'npm test');
      expect(tracker.mark({ id: 'R1', status: 'met', evidence: [{ command: 'npm test' }] }).ok).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('takes a check that already passed after the edit as the proof for a source file, and not an older or a failed one', async () => {
    const root = await project(true);
    try {
      const tracker = await WorkTracker.open(root, 'f1-passed', feature());
      run(tracker, 'npm test');
      edit(tracker, 'src/guards.ts');
      const mark = () => tracker.mark({ id: 'R1', status: 'met', evidence: [{ file: 'src/guards.ts' }] });
      expect(mark().ok).toBe(false);
      run(tracker, 'node scripts/print.js');
      expect(mark().ok).toBe(false);
      run(tracker, 'npm test');
      run(tracker, 'npm test', { content: '1 failing', command: 'npm test', exitCode: 1 });
      expect(mark().ok).toBe(false);
      run(tracker, 'npm test');
      const met = mark();
      expect(met.ok && met.message).toMatch(/proven by: .*src\/guards\.ts.*npm test/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('accepts a file alone for docs, and for source when the project has no check', async () => {
    const withCheck = await project(true);
    const bare = await project(false);
    try {
      const docs = await WorkTracker.open(withCheck, 'f1-docs', feature());
      edit(docs, 'docs/guards.md');
      expect(docs.mark({ id: 'R1', status: 'met', files: ['docs/guards.md'] }).ok).toBe(true);
      const nochecks = await WorkTracker.open(bare, 'f1-bare', feature());
      edit(nochecks, 'src/guards.ts');
      expect(nochecks.mark({ id: 'R1', status: 'met', files: ['src/guards.ts'] }).ok).toBe(true);
    } finally {
      await rm(withCheck, { recursive: true, force: true });
      await rm(bare, { recursive: true, force: true });
    }
  });

  it('does not count a check that ran no tests as a pass', async () => {
    const tracker = await WorkTracker.open(null, 'f3-no-tests', feature());
    edit(tracker, 'src/guards.ts');
    run(tracker, 'node --test', { content: 'ℹ tests 0\nℹ pass 0\nℹ fail 0\n', command: 'node --test', exitCode: 0 });
    const marked = tracker.mark({ id: 'R1', status: 'met', evidence: [{ command: 'node --test' }] });
    expect(marked.ok).toBe(false);
    expect(marked.ok === false && marked.error).toMatch(/ran no tests/);
  });
});

describe('WorkTracker: unchecked source edits end the run as blockers (F2)', () => {
  it('lists source changed after the last check among the blockers until a check passes', async () => {
    const tracker = await WorkTracker.open(null, 'f2-blockers', createImplementationContract('Add the guards', '## Acceptance\n- Guards reject bad input.'));
    tracker.setUnchecked('source files changed after the last edit, and no test ran after it.');
    expect(tracker.blockers()).toContain('Not checked: source files changed after the last edit, and no test ran after it.');
    tracker.setUnchecked(null);
    expect(tracker.blockers().some((line) => line.includes('no test ran'))).toBe(false);
  });
});

describe('an action that was itself asked for', () => {
  const ok = { content: 'Done.', isError: false };
  const work = async (requirement: string) => {
    const tracker = await WorkTracker.open(null, 's', { id: 'c', requirements: [] } as never);
    tracker.declare({ kind: 'other', requirements: [requirement] });
    return tracker;
  };

  it('is proof once the tool has succeeded, and only then', async () => {
    const tracker = await work('Tell me what its last line said.');
    expect(tracker.mark({ id: 'R1', status: 'met', evidence: { tool: 'tell_person' } })).toMatchObject({ ok: false, error: expect.stringContaining('has not succeeded') });
    tracker.observe('tell_person', {}, { ...ok, isError: true }, []);
    expect(tracker.mark({ id: 'R1', status: 'met', evidence: { tool: 'tell_person' } }).ok).toBe(false);
    tracker.observe('tell_person', {}, ok, []);
    expect(tracker.mark({ id: 'R1', status: 'met', evidence: { tool: 'tell_person' } })).toMatchObject({ ok: true, message: expect.stringContaining('tell_person, used in this run') });
    expect(tracker.blockers()).toEqual([]);
  });

  it('is offered when a claim names a command that never ran', async () => {
    const tracker = await work('Watch it with a monitor.');
    tracker.observe('monitor', {}, ok, []);
    expect(tracker.mark({ id: 'R1', status: 'met', evidence: { command: 'monitor watched it' } })).toMatchObject({ ok: false, error: expect.stringContaining('cite {tool}: monitor') });
  });

  it('never stands for reading, editing or running', async () => {
    const tracker = await work('Fix sum().');
    for (const name of ['read_file', 'edit_file', 'run_command']) {
      tracker.observe(name, {}, ok, []);
      expect(tracker.mark({ id: 'R1', status: 'met', evidence: { tool: name } })).toMatchObject({ ok: false, error: expect.stringContaining('cannot be cited') });
    }
  });

  it('records what a proposal cannot show as checked after Keep, and does not send it back', async () => {
    const tracker = await WorkTracker.open(null, 's', createImplementationContract('Add it'));
    tracker.declare({ kind: 'feature', requirements: ['largest returns the highest price', 'tests are added'] });
    edit(tracker, 'src/a.ts');
    expect(tracker.completionHold(true, true)).toBeNull();
    expect(tracker.blockers()).toHaveLength(2);
    expect(tracker.blockers()[0]).toMatch(/Not checked: largest returns the highest price \(.*after you keep/);
  });

  it('still asks when a proposal run changed nothing, and when a run that can check left one open', async () => {
    const tracker = await WorkTracker.open(null, 's', createImplementationContract('Add it'));
    tracker.declare({ kind: 'feature', requirements: ['largest returns the highest price'] });
    expect(tracker.completionHold(true, true)).toMatch(/still open/);
    edit(tracker, 'src/a.ts');
    expect(tracker.completionHold(true)).toMatch(/still open/);
  });
});
