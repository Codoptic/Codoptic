import { describe, expect, it } from 'vitest';
import { splitCommandLine } from '../commandLine';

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
});
