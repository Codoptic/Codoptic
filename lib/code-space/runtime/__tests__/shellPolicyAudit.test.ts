import { describe, expect, it } from 'vitest';
import { decideShellCommand } from '../shell/policy';
import { overwriteTargets } from '../tools/terminalTools';

const opts = { root: '/projects/app' };

describe('shell policy (audit pass 1, terminal)', () => {
  it('denies a fork bomb under any function name, not only ":"', () => {
    expect(decideShellCommand(':(){ :|:& };:', opts).verdict).toBe('deny');
    expect(decideShellCommand('bomb(){ bomb|bomb& };bomb', opts).verdict).toBe('deny');
  });

  it('asks before cd -P out of the project, even with the -P flag', () => {
    expect(decideShellCommand('cd -P /etc && echo k >> authorized_keys', opts).verdict).toBe('ask');
  });

  it('denies rm -rf of the home folder written as ${HOME}', () => {
    expect(decideShellCommand('rm -rf ${HOME}', opts).verdict).toBe('deny');
    expect(decideShellCommand('rm -rf $HOME', opts).verdict).toBe('deny');
  });

  it('asks before a program hook set in front of a command', () => {
    expect(decideShellCommand("GIT_EXTERNAL_DIFF='touch x' git diff", opts).verdict).toBe('ask');
  });

  it('asks before git -c, which can set a program hook', () => {
    expect(decideShellCommand("git -c core.fsmonitor='touch x' status", opts).verdict).toBe('ask');
  });

  it('asks before git restore and checkout, which discard working-tree edits', () => {
    expect(decideShellCommand('git restore src/app.ts', opts).verdict).toBe('ask');
    expect(decideShellCommand('git checkout -f', opts).verdict).toBe('ask');
  });
});

describe('overwriteTargets (audit pass 1, terminal)', () => {
  it('counts 2>, &> and >| as overwrites', () => {
    expect(overwriteTargets('npm test 2> data/sales.csv')).toContain('data/sales.csv');
    expect(overwriteTargets('echo x &> out.txt')).toContain('out.txt');
    expect(overwriteTargets('echo x >| out.txt')).toContain('out.txt');
  });

  it('does not count append, fd duplication or stdout to stderr', () => {
    expect(overwriteTargets('echo x >> log.txt')).toEqual([]);
    expect(overwriteTargets('npm test 2>&1')).toEqual([]);
  });
});
