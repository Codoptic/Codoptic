import { describe, expect, it } from 'vitest';
import { decideShellCommand } from '../shell/policy';

// QA pass 1 (F2, F3, F7, F8, F13): the shell policy judged only redirects. A copy, move, tee, in-place edit or output flag
// wrote wherever it liked, which matters most where no sandbox runs (Linux), and a protected folder reached through a
// wrapper or another casing was missed.

const opts = { root: '/work/repo' };
const verdict = (line: string) => decideShellCommand(line, opts).verdict;

describe('a write that leaves the project asks', () => {
  it.each([
    'cp a.txt ~/.ssh/authorized_keys',
    'cp a.txt /etc/hosts',
    'mv a.txt ../outside.txt',
    'echo hi | tee ../out',
    'tee /Users/x/.zshrc < a.txt',
    'sed -i s/a/b/ /etc/hosts',
    'sed -i.bak -e s/a/b/ ../x',
    'sort -o /etc/x a.txt',
    'git diff --output=/etc/x',
    'find . -fprint /etc/x',
    'install -m 755 a ~/.local/bin/x',
    'touch ../x',
    'truncate -s 0 ../x',
    'rsync -a src/ /etc/target/',
    'cp -t /etc a.txt',
  ])('%s', (line) => {
    expect(verdict(line)).toBe('ask');
  });

  it('a destination built from a variable cannot be checked, so it asks', () => {
    expect(verdict('cp a.txt "$TARGET"')).toBe('ask');
  });
});

describe('a write inside the project stays allowed', () => {
  it.each(['cp a.txt b.txt', 'mv src/a.ts src/b.ts', 'sed -i s/a/b/ src/x.ts', 'sed -i -e s/a/b/ src/x.ts', 'tee out.txt', 'echo hi | tee logs/out.txt', 'touch notes.md', 'cp a.txt /tmp/a.txt', 'sort -o sorted.txt a.txt'])('%s', (line) => {
    expect(verdict(line)).toBe('allow');
  });
});

describe('protected project files asks, whatever the command or its casing', () => {
  it.each([
    'cp a.txt .git/hooks/pre-commit',
    'cp a.txt .git/config',
    'cp a.txt .GIT/hooks/pre-commit',
    'mv a.txt .Git/Config',
    'tee .agent/hooks.json < a.json',
    'cp a.txt .cursor/rules/x.mdc',
    'cp a.txt sub/AGENTS.md',
    'cp a.txt .mcp.json',
  ])('%s', (line) => {
    expect(verdict(line)).toBe('ask');
  });

  it('the trust and token state is denied', () => {
    expect(verdict('cp a.txt .codoptic-cache/api-token')).toBe('deny');
  });
});

describe('wrappers and aliases do not hide a write (F8)', () => {
  it.each(['env FOO=1 cp a ../x', 'command cp a ../x', 'builtin cd .. ', 'nice -n 5 cp a ../x', 'time cp a ../x', 'nohup cp a ../x', 'stdbuf -o0 cp a ../x', 'timeout 5 cp a ../x'])('%s', (line) => {
    expect(verdict(line)).toBe('ask');
  });

  it('git global options that move git outside the project ask', () => {
    for (const line of ['git -C ../ status', 'git -C /etc log', 'git --git-dir=../.git log', 'git --work-tree=/etc status', 'git -c core.sshCommand=x fetch', 'git -c alias.s=!x s', 'git -c core.pager=x log']) {
      expect(verdict(line), line).toBe('ask');
    }
    expect(verdict('git -C src status')).toBe('allow');
    expect(verdict('git log --oneline')).toBe('allow');
  });
});

describe('programs that act outside the shell ask (F13)', () => {
  it.each(['open x.command', 'open -a Terminal x.sh', 'osascript -e foo', 'xdg-open x', 'crontab -e', 'defaults write com.apple.x y 1', 'launchctl load x', 'security find-generic-password -s x'])('%s', (line) => {
    expect(verdict(line)).toBe('ask');
  });
});

describe('a command that starts outside the project asks (QA C-4)', () => {
  it('whatever it runs', () => {
    expect(decideShellCommand('git status', { root: '/work/repo', cwd: '/work' }).verdict).toBe('ask');
    expect(decideShellCommand('npm install', { root: '/work/repo', cwd: '/work/other' }).verdict).toBe('ask');
    expect(decideShellCommand('git status', { root: '/work/repo', cwd: '/work/repo/sub' }).verdict).toBe('allow');
    expect(decideShellCommand('git status', { root: '/work/repo', cwd: '/work/repo' }).verdict).toBe('allow');
    expect(decideShellCommand('git status', { root: '/work/repo', cwd: '/work/repo-other' }).verdict).toBe('ask');
  });
});
