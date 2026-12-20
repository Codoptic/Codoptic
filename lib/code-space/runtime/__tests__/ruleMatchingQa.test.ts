import { describe, expect, it } from 'vitest';
import { evaluateRules, parseRule } from '../permissionRules';

// QA pass 1 (F6, F7, F8, F12): an allow rule must not cover a redirect, a deny or ask rule must see through wrappers, git
// options and letter case, and a patch body names the files it changes.

const root = '/work/repo';
const rules = (effect: 'allow' | 'ask' | 'deny', ...list: string[]) => ({ allow: [], ask: [], deny: [], [effect]: list });
const verdict = (set: ReturnType<typeof rules>, tool: string, input: Record<string, unknown>) => evaluateRules(set, tool, input, root)?.effect ?? null;

describe('an allow rule covers only the command, not a write it carries (F6)', () => {
  const allow = rules('allow', 'run_command(npm test:*)');
  it('matches the plain command', () => expect(verdict(allow, 'run_command', { command: 'npm test' })).toBe('allow'));
  it.each(['npm test > ~/.zshrc', 'npm test >> notes.txt', 'npm test 2> err.log', 'npm test | tee out.log'])('%s does not', (command) => {
    expect(verdict(allow, 'run_command', { command })).toBeNull();
  });
  it('a redirect that writes nowhere does not disqualify it', () => {
    expect(verdict(allow, 'run_command', { command: 'npm test > /dev/null 2>&1' })).toBe('allow');
    expect(verdict(allow, 'run_command', { command: 'npm test 2>&1' })).toBe('allow');
  });
});

describe('a deny or ask rule sees through wrappers and git options (F8)', () => {
  const deny = rules('deny', 'run_command(git push:*)', 'run_command(rm:*)');
  it.each([
    'git push origin main',
    'git -C . push origin main',
    'git -c core.pager=x push',
    'git --no-pager push',
    'git --git-dir=.git push',
    'env FOO=1 git push',
    'command rm x',
    'env rm -rf x',
    'nice -n 5 rm x',
    'timeout 5 git push',
    'nohup rm x',
    'time rm x',
    '/bin/rm x',
    'FOO=1 rm x',
  ])('%s', (command) => {
    expect(verdict(deny, 'run_command', { command })).toBe('deny');
  });
  it('does not match another git subcommand', () => {
    expect(verdict(deny, 'run_command', { command: 'git -C . status' })).toBeNull();
  });
});

describe('path rules ignore letter case for deny and ask, as the file system does (F7)', () => {
  it.each(['.ENV', '.Env', 'src/.env', 'SRC/.ENV'])('deny edit_file(.env) matches %s', (file) => {
    expect(verdict(rules('deny', 'edit_file(.env)'), 'edit_file', { path: file })).toBe('deny');
  });
  it('a deny on a folder glob matches another casing', () => {
    expect(verdict(rules('deny', 'read_file(secrets/**)'), 'read_file', { path: 'Secrets/Key.pem' })).toBe('deny');
  });
  it('an allow rule stays case-sensitive: it must not cover a different file on a case-sensitive file system', () => {
    expect(verdict(rules('allow', 'edit_file(src/**)'), 'edit_file', { path: 'SRC/x.ts' })).toBeNull();
    expect(verdict(rules('allow', 'edit_file(src/**)'), 'edit_file', { path: 'src/x.ts' })).toBe('allow');
  });
});

describe('every path key a file tool may use is read (F12)', () => {
  it('a deny rule matches the other path keys', () => {
    const set = rules('deny', 'edit_file(.env)');
    for (const key of ['newPath', 'fileName', 'filename', 'oldPath']) expect(verdict(set, 'edit_file', { [key]: '.env' }), key).toBe('deny');
  });
  it('propose_patch names its files in an array', () => {
    expect(verdict(rules('deny', 'propose_patch(.env)'), 'propose_patch', { files: [{ path: '.ENV', after: 'x' }] })).toBe('deny');
  });
});

describe('sanity', () => {
  it('parses a rule', () => expect(parseRule('run_command(npm test:*)')).toBeTruthy());
});
