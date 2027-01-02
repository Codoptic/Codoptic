import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { failureLines } from '../checkOutput';
import { changedOnlyDocumentation, isDocumentationOnlyChange, markPreExistingFailures, recoverInterruptedBaseline, sameFailureAsBaseline } from '../validationBaseline';
import type { LedgerEntry } from '../tools/context';
import type { TerminalCommand } from '../terminalPolicy';
import type { ValidationRunResult } from '../validationRunner';
import { Supervisor } from '../supervisor';

// Re-bench round 1: a run asked only to write SPEC.md was sent to repair the project's build, which needs DATABASE_URL and failed
// before the run too. It spent 14 minutes and 6M tokens and edited package.json. Only failures the run caused count now.

const build: TerminalCommand = { command: 'npm', args: ['run', 'build'], kind: 'build', reason: 'build' } as TerminalCommand;
const result = (status: ValidationRunResult['status'], output: string): ValidationRunResult =>
  ({ command: 'npm run build', kind: 'build', status, output, durationMs: 1, exitCode: status === 'passed' ? 0 : 1 }) as ValidationRunResult;

describe('isDocumentationOnlyChange', () => {
  it('is true for prose and images only', () => {
    expect(isDocumentationOnlyChange(['SPEC.md', 'docs/guide.rst', 'img/a.png', 'LICENSE'])).toBe(true);
  });
  it('is false when any code, config or MDX changed, and for no change', () => {
    expect(isDocumentationOnlyChange(['SPEC.md', 'src/a.ts'])).toBe(false);
    expect(isDocumentationOnlyChange(['package.json'])).toBe(false);
    expect(isDocumentationOnlyChange(['docs/page.mdx'])).toBe(false);
    expect(isDocumentationOnlyChange(['requirements.txt'])).toBe(false);
    expect(isDocumentationOnlyChange([])).toBe(false);
  });
});

describe('sameFailureAsBaseline', () => {
  const env = 'Error: DATABASE_URL is not set\n  at build (12 ms)';
  it('is true when every failure line was already there, timings aside', () => {
    expect(sameFailureAsBaseline(result('failed', 'Error: DATABASE_URL is not set\n  at build (40 ms)'), result('failed', env))).toBe(true);
  });
  it('is false when the run adds a failure line', () => {
    expect(sameFailureAsBaseline(result('failed', `${env}\nsrc/a.ts(3,1): error TS2304: Cannot find name 'x'.`), result('failed', env))).toBe(false);
  });
  it('is false when the baseline passed', () => {
    expect(sameFailureAsBaseline(result('failed', env), result('passed', 'ok'))).toBe(false);
  });
  it('ignores lines that report no failure', () => {
    expect([...failureLines('✓ adds numbers\nBuilt in 3.2s\n✗ subtracts').keys()]).toEqual(['✗ subtracts']);
  });
  it('is false for output with no recognisable failure line, such as a hang', () => {
    expect(sameFailureAsBaseline(result('failed', 'Killed'), result('failed', env))).toBe(false);
  });
  it('counts repeats: a second copy of an old error is a new failure', () => {
    const before = 'a.ts\n  10:5  error  Unexpected any';
    const after = 'a.ts\n  10:5  error  Unexpected any\nb.ts\n  40:3  error  Unexpected any';
    expect(sameFailureAsBaseline(result('failed', after), result('failed', before))).toBe(false);
  });
});

describe('markPreExistingFailures', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'baseline-'));
    await writeFile(path.join(root, 'a.ts'), 'after\n', 'utf8');
    await writeFile(path.join(root, 'new.ts'), 'created\n', 'utf8');
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));
  const ledger = (): Map<string, LedgerEntry> =>
    new Map([
      ['a.ts', { beforeContent: 'before\n', afterContent: 'after\n', deleted: false, existedBefore: true }],
      ['new.ts', { beforeContent: '', afterContent: 'created\n', deleted: false, existedBefore: false }],
    ]);

  it('leaves no folder of its own in the project', async () => {
    await markPreExistingFailures({ root, results: [result('failed', 'Error: x')], commands: [build], ledger: ledger(), runCommand: async () => result('failed', 'Error: x') });
    expect(existsSync(path.join(root, '.agent'))).toBe(false);
    expect(await readFile(path.join(root, 'a.ts'), 'utf8')).toBe('after\n');
  });

  it('runs the command on the original files, marks a failure that was already there, and puts the run\'s files back', async () => {
    const seen: Array<{ a: string; newExists: boolean }> = [];
    const out = await markPreExistingFailures({
      root,
      results: [result('failed', 'Error: DATABASE_URL is not set')],
      commands: [build],
      ledger: ledger(),
      runCommand: async () => {
        seen.push({ a: await readFile(path.join(root, 'a.ts'), 'utf8'), newExists: existsSync(path.join(root, 'new.ts')) });
        return result('failed', 'Error: DATABASE_URL is not set');
      },
    });
    expect(seen).toEqual([{ a: 'before\n', newExists: false }]);
    expect(out[0]).toMatchObject({ status: 'skipped', preExisting: true });
    expect(await readFile(path.join(root, 'a.ts'), 'utf8')).toBe('after\n');
    expect(await readFile(path.join(root, 'new.ts'), 'utf8')).toBe('created\n');
  });

  const noTests = '> node --test\n\nℹ tests 0\nℹ pass 0\nℹ fail 0';
  const runNone = (changes: Map<string, LedgerEntry>, before = noTests) => markPreExistingFailures({ root, results: [result('failed', noTests)], commands: [build], ledger: changes, runCommand: async () => result('passed', before) });
  const commitOriginals = () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    writeFileSync(path.join(root, 'a.ts'), 'before\n');
    rmSync(path.join(root, 'new.ts'));
    git('init');
    git('add', 'a.ts');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-m', 'originals');
    writeFileSync(path.join(root, 'a.ts'), 'after\n');
    writeFileSync(path.join(root, 'new.ts'), 'created\n');
  };

  it('does not block on a test command that ran no tests before the run either', async () => {
    commitOriginals();
    const out = await runNone(ledger());
    expect(out[0]).toMatchObject({ status: 'skipped', preExisting: true });
    expect(out[0]!.output).toContain('ran no tests');
  });

  it('still blocks when the tests ran before the run and none run now', async () => {
    commitOriginals();
    expect((await runNone(ledger(), 'ℹ tests 3\nℹ pass 3\nℹ fail 0'))[0]).toMatchObject({ status: 'failed' });
  });

  it('still blocks when something was changed behind the ledger, or git cannot say', async () => {
    // No repository: nothing shows whether a shell command removed the tests.
    expect((await runNone(ledger()))[0]).toMatchObject({ status: 'failed' });
    commitOriginals();
    writeFileSync(path.join(root, 'deleted-or-written-by-a-shell-command.ts'), 'x\n');
    expect((await runNone(ledger()))[0]).toMatchObject({ status: 'failed' });
    expect((await runNone(new Map()))[0]).toMatchObject({ status: 'failed' });
  });

  it('keeps a failure the run caused', async () => {
    const out = await markPreExistingFailures({
      root,
      results: [result('failed', "src/a.ts: error TS2304: Cannot find name 'x'.")],
      commands: [build],
      ledger: ledger(),
      runCommand: async () => result('passed', 'built'),
    });
    expect(out[0]).toMatchObject({ status: 'failed' });
    expect(out[0]!.preExisting).toBeUndefined();
  });

  it('restores the run\'s version over a file a check rewrote, and keeps the rewritten one aside', async () => {
    await markPreExistingFailures({
      root,
      results: [result('failed', 'Error: x')],
      commands: [build],
      ledger: ledger(),
      runCommand: async () => {
        await writeFile(path.join(root, 'a.ts'), 'formatted\n', 'utf8');
        return result('failed', 'Error: x');
      },
    });
    expect(await readFile(path.join(root, 'a.ts'), 'utf8')).toBe('after\n');
    expect(await readFile(path.join(root, '.agent/baseline/set-aside/a.ts'), 'utf8')).toBe('formatted\n');
    expect(existsSync(path.join(root, '.agent/baseline/restore.json'))).toBe(false);
  });

  it('keeps the original results when taking the baseline throws', async () => {
    const out = await markPreExistingFailures({
      root, results: [result('failed', 'Error: x')], commands: [build], ledger: ledger(),
      runCommand: async () => { throw new Error('spawn failed'); },
    });
    expect(out[0]).toMatchObject({ status: 'failed' });
    expect(await readFile(path.join(root, 'a.ts'), 'utf8')).toBe('after\n');
  });

  it('replays an interrupted baseline: the run\'s edits come back after a crash', async () => {
    let crashedWith = '';
    await markPreExistingFailures({
      root, results: [result('failed', 'Error: x')], commands: [build], ledger: ledger(),
      runCommand: async () => {
        crashedWith = await readFile(path.join(root, '.agent/baseline/restore.json'), 'utf8');
        return result('failed', 'Error: x');
      },
    });
    // Simulate the crash: originals on disk, journal still present.
    await writeFile(path.join(root, 'a.ts'), 'before\n', 'utf8');
    await rm(path.join(root, 'new.ts'));
    await mkdir(path.join(root, '.agent/baseline'), { recursive: true });
    await writeFile(path.join(root, '.agent/baseline/restore.json'), crashedWith, 'utf8');
    expect(await recoverInterruptedBaseline(root)).toBe(2);
    expect(await readFile(path.join(root, 'a.ts'), 'utf8')).toBe('after\n');
    expect(await readFile(path.join(root, 'new.ts'), 'utf8')).toBe('created\n');
  });

  it('never writes through a symlink that leaves the repository', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'outside-'));
    await writeFile(path.join(outside, 'secret.ts'), 'outside\n', 'utf8');
    await symlink(outside, path.join(root, 'link'));
    const entries = new Map<string, LedgerEntry>([['link/secret.ts', { beforeContent: 'clobbered\n', afterContent: 'outside\n', deleted: false, existedBefore: true }]]);
    await markPreExistingFailures({ root, results: [result('failed', 'Error: x')], commands: [build], ledger: entries, runCommand: async () => result('failed', 'Error: x') });
    expect(await readFile(path.join(outside, 'secret.ts'), 'utf8')).toBe('outside\n');
    await rm(outside, { recursive: true, force: true });
  });

  it('takes no baseline when the run changed files outside its ledger (through the shell)', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: root });
    await writeFile(path.join(root, 'package.json'), '{}\n', 'utf8');
    let calls = 0;
    const out = await markPreExistingFailures({ root, results: [result('failed', 'Error: x')], commands: [build], ledger: ledger(), runCommand: async () => (calls++, result('failed', 'Error: x')) });
    expect(calls).toBe(0);
    expect(out[0]).toMatchObject({ status: 'failed' });
  });

  it('runs each baseline once per run', async () => {
    const cache = new Map<string, ValidationRunResult>();
    let calls = 0;
    const once = () =>
      markPreExistingFailures({ root, results: [result('failed', 'Error: x')], commands: [build], ledger: ledger(), cache, runCommand: async () => (calls++, result('failed', 'Error: x')) });
    await once();
    await once();
    expect(calls).toBe(1);
  });
});

describe('changedOnlyDocumentation', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'docs-only-'));
    execFileSync('git', ['init', '-q'], { cwd: root });
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));
  it('is true when the ledger and git both show only prose', async () => {
    await writeFile(path.join(root, 'SPEC.md'), '# x\n', 'utf8');
    expect(await changedOnlyDocumentation(root, ['SPEC.md'])).toBe(true);
  });
  it('is false when git shows a code change the ledger does not have', async () => {
    await writeFile(path.join(root, 'SPEC.md'), '# x\n', 'utf8');
    await writeFile(path.join(root, 'package.json'), '{}\n', 'utf8');
    expect(await changedOnlyDocumentation(root, ['SPEC.md'])).toBe(false);
  });
  it('ignores changes outside a project folder that sits inside a larger repository', async () => {
    const project = path.join(root, 'project');
    await mkdir(project);
    await writeFile(path.join(root, 'package.json'), '{}\n', 'utf8');
    await writeFile(path.join(project, 'SPEC.md'), '# x\n', 'utf8');
    expect(await changedOnlyDocumentation(project, ['SPEC.md'])).toBe(true);
    await writeFile(path.join(project, 'app.ts'), 'export {};\n', 'utf8');
    expect(await changedOnlyDocumentation(project, ['SPEC.md'])).toBe(false);
  });
});

describe('Supervisor', () => {
  const base = { ledgerSize: 1, coherence: [], unresolvedEditFailures: '' };
  it('does not block on a pre-existing failure and says it was already failing', () => {
    const verdict = new Supervisor().reconcile({
      ...base,
      validationRuns: [{ ...result('skipped', 'x'), preExisting: true }, { ...result('passed', 'ok'), command: 'npm test', kind: 'test' } as ValidationRunResult],
    });
    expect(verdict.status).toBe('verified');
    expect(verdict.summary).toMatch(/Already failing before this run.*npm run build/);
  });
  it('verifies a documentation-only change with no checks', () => {
    const verdict = new Supervisor().reconcile({ ...base, validationRuns: [], documentationOnly: true });
    expect(verdict.status).toBe('verified');
    expect(verdict.summary).toMatch(/Only documentation changed/);
  });
});
