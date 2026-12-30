import { describe, expect, it } from 'vitest';
import { standaloneAnswer } from '../tools/terminalTools';

// grep and rg exit 1 when nothing matched. That is an answer, not a failed command, but only when the command itself reports no error.
describe('exit 1 from a search is an answer', () => {
  it('says so for one search, and for one at the end of a pipe or after cd', () => {
    expect(standaloneAnswer('grep -rn foo src')).toBe('No matches: nothing matched');
    expect(standaloneAnswer('cat a.ts | grep foo')).toBe('No matches: nothing matched');
    expect(standaloneAnswer('cd app && grep -rn foo src')).toBe('No matches: nothing matched');
    expect(standaloneAnswer('cd app && rg foo')).toBe('No matches: nothing matched');
  });

  it('is not an answer when the command also printed an error', () => {
    expect(standaloneAnswer('grep -rn foo secret.txt', 'grep: secret.txt: Permission denied')).toBeNull();
    expect(standaloneAnswer('cd missing && grep -rn foo src', 'cd: no such file or directory: missing')).toBeNull();
    expect(standaloneAnswer('cat missing.ts | grep foo', 'cat: missing.ts: No such file or directory')).toBeNull();
  });

  it('is not an answer when a later command decides the exit, or a step before the search is not cd', () => {
    expect(standaloneAnswer('grep foo a.ts; echo done')).toBeNull();
    expect(standaloneAnswer('npm run build && grep foo dist')).toBeNull();
    expect(standaloneAnswer('grep foo a.ts || true')).toBeNull();
    expect(standaloneAnswer('npm test')).toBeNull();
  });
});
