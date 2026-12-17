import { describe, expect, it } from 'vitest';
import { shellOperatorAdvice, splitAndChain, splitCommandLine } from '../commandLine';

describe('splitCommandLine', () => {
  it('splits a whole command line into program and args, honouring quotes', () => {
    expect(splitCommandLine('node --test')).toEqual({ ok: true, command: 'node', args: ['--test'] });
    expect(splitCommandLine(`git commit -m "fix: a b" --author='A B'`)).toEqual({ ok: true, command: 'git', args: ['commit', '-m', 'fix: a b', '--author=A B'] });
  });

  it('refuses shell syntax instead of passing it to a program', () => {
    for (const line of ['ls | grep x', 'npm test && npm run build', 'echo hi > out.txt', 'a;b', 'echo `id`', 'echo $(id)', 'echo "open']) {
      expect(splitCommandLine(line).ok).toBe(false);
    }
  });

  it('ignores a stderr merge, since output is captured together', () => {
    expect(splitCommandLine('npm test 2>&1')).toEqual({ ok: true, command: 'npm', args: ['test'] });
    expect(splitCommandLine('node --test 2>&1 --foo')).toEqual({ ok: true, command: 'node', args: ['--test', '--foo'] });
    expect(splitCommandLine('echo a2>&1').ok).toBe(false);
  });
});

describe('splitAndChain', () => {
  it('splits plain && chains outside quotes', () => {
    expect(splitAndChain('npm run build && npm test')).toEqual(['npm run build', 'npm test']);
    expect(splitAndChain('echo "a && b" && ls')).toEqual(['echo "a && b"', 'ls']);
  });
  it('declines anything that is not a pure && chain', () => {
    for (const line of ['npm test', 'a || b', 'a ; b', 'a &&', '&& a', 'a & b']) expect(splitAndChain(line)).toBeNull();
  });
});

describe('shellOperatorAdvice', () => {
  it('points redirects at the edit tools and pipes at artifacts', () => {
    expect(shellOperatorAdvice('shell operator ">"')).toMatch(/edit_file/);
    expect(shellOperatorAdvice('shell operator "<<"')).toMatch(/create_files/);
    expect(shellOperatorAdvice('shell operator "|"')).toMatch(/read_artifact/);
  });
});
