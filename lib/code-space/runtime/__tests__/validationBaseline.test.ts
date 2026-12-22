import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { failureLines, isDocumentationOnlyChange, markPreExistingFailures, sameFailureAsBaseline } from '../validationBaseline';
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
    expect(failureLines('✓ adds numbers\nBuilt in 3.2s\n✗ subtracts')).toEqual(new Set(['✗ subtracts']));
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

  it('does not overwrite a file someone changed while the baseline ran', async () => {
    await markPreExistingFailures({
      root,
      results: [result('failed', 'Error: x')],
      commands: [build],
      ledger: ledger(),
      runCommand: async () => {
        await writeFile(path.join(root, 'a.ts'), 'edited by the user\n', 'utf8');
        return result('failed', 'Error: x');
      },
    });
    expect(await readFile(path.join(root, 'a.ts'), 'utf8')).toBe('edited by the user\n');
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
