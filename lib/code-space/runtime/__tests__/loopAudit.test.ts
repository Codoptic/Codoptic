import { isValidationCommand } from '../completionEvidence';
import { Supervisor } from '../supervisor';
import { isRiskyTerminalCommand } from '../terminalPolicy';
import { overwriteTargets } from '../tools/terminalTools';
import { describe, expect, it } from 'vitest';
import { RepeatGuard } from '../repeatGuard';

describe('repeat guard keys (audit TL-4)', () => {
  it('treats a repeat with reworded justification as the same call', () => {
    const guard = new RepeatGuard();
    const output = 'same file contents';
    guard.record('read_file', { path: 'a.ts', reason: 'first wording' }, output, false);
    guard.record('read_file', { path: 'a.ts', reason: 'second wording' }, output, false);
    const third = guard.record('read_file', { path: 'a.ts', reason: 'third wording' }, output, false);
    expect(third).toBe('warn');
  });

  it('still tells apart calls whose real arguments differ', () => {
    const guard = new RepeatGuard();
    const output = 'same output';
    guard.record('read_file', { path: 'a.ts', startLine: 1 }, output, false);
    const second = guard.record('read_file', { path: 'a.ts', startLine: 2 }, output, false);
    expect(second).toBe('ok');
    expect(RepeatGuard.keyOf('read_file', { path: 'a.ts', reason: 'x' })).toBe(RepeatGuard.keyOf('read_file', { path: 'a.ts' }));
    expect(RepeatGuard.keyOf('read_file', { path: 'a.ts' })).not.toBe(RepeatGuard.keyOf('read_file', { path: 'b.ts' }));
  });
});

const cmd = (line: string) => {
  const [command = '', ...args] = line.split(/\s+/);
  return { command, args, cwd: '.', timeoutMs: 1000 } as never;
};

describe('shell audit: file writers and inline code (TM-8, TM-11)', () => {
  it('names the destination of cp and the operand of an in-place sed or perl', () => {
    expect(overwriteTargets('cp template.env data/sales.csv')).toContain('data/sales.csv');
    expect(overwriteTargets('sed -i s/a/b/ config.json')).toContain('config.json');
    expect(overwriteTargets('perl -pi -e s/a/b/ notes.txt')).toContain('notes.txt');
    expect(overwriteTargets('sed s/a/b/ config.json')).toEqual([]);
  });

  it('asks before inline perl and in-place edits, including combined flags', () => {
    expect(isRiskyTerminalCommand(cmd('perl -pe s/a/b/ notes.txt'), { modelIssued: true })).toBe(true);
    expect(isRiskyTerminalCommand(cmd('perl -i -p script.pl'), { modelIssued: true })).toBe(true);
  });
});


describe('supervisor summary (audit GM-2)', () => {
  it('does not claim validation passed when only the manual-review sentinel ran', () => {
    const verdict = new Supervisor().reconcile({
      ledgerSize: 1,
      coherence: [],
      validationRuns: [{ kind: 'typecheck', command: 'manual review', status: 'skipped', output: '', durationMs: 0 }],
      unresolvedEditFailures: '',
    } as never);
    expect(verdict.summary).not.toContain('validation green');
    expect(verdict.summary).toContain('manual review only');
  });
});


describe('validation command detection (audit GM-5)', () => {
  it('does not count a read-only command that names a check word', () => {
    expect(isValidationCommand('grep -n test src/app.ts')).toBe(false);
    expect(isValidationCommand('rg "lint" src')).toBe(false);
  });
  it('still counts real test and build runs', () => {
    expect(isValidationCommand('npm test')).toBe(true);
    expect(isValidationCommand('npx vitest run')).toBe(true);
    expect(isValidationCommand('/usr/bin/pytest -q')).toBe(true);
  });
});
