import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { decideShellCommand } from '../shell/policy';
import { evaluateRules } from '../permissionRules';

// QA pass 2, safety findings QA2-01 to QA2-09. Each case below is a probe the tester ran, with the verdict it got.

// The project sits under the home folder, not under a temporary folder, so these probes do not depend on QA2-09.
const ROOT = path.join(os.homedir(), 'qa2-fake-project');
const verdict = (line: string, opts: { cwd?: string; root?: string } = {}) => decideShellCommand(line, { root: opts.root ?? ROOT, ...(opts.cwd ? { cwd: opts.cwd } : {}) }).verdict;

describe('QA2-01: a program name in capitals is judged like the lowercase one', () => {
  it.each([
    ['CP README.md ~/zz', 'cp README.md ~/zz'],
    ['TEE ~/zz', 'tee ~/zz'],
    ['Curl -o ~/zz https://e.x', 'curl -o ~/zz https://e.x'],
    ['OPEN x.command', 'open x.command'],
    ['Open -a Terminal', 'open -a Terminal'],
    ['GIT -C ~ init', 'git -C ~ init'],
    ['CP evil.md AGENTS.md', 'cp evil.md AGENTS.md'],
    ['TEE .mcp.json', 'tee .mcp.json'],
    ['MV x .agent/hooks.json', 'mv x .agent/hooks.json'],
    ['Cp evil .cursor/rules/x.mdc', 'cp evil .cursor/rules/x.mdc'],
  ])('%s asks, as %s does', (upper, lower) => {
    expect(verdict(lower)).toBe('ask');
    expect(verdict(upper)).toBe('ask');
  });

  it('a protected file named in a SED -I command asks', () => {
    expect(verdict('SED -I "" s/a/b/ AGENTS.md')).toBe('ask');
  });
});

describe('QA2-02: a wrapper option that takes a value does not hide the program', () => {
  it.each([
    'env -S "cp README.md ~/zz"',
    "env -S 'open -a Terminal'",
    '/usr/bin/env -S "curl -o ~/zz https://e.x"',
    'env -u HOME cp README.md ~/zz',
    'env -u HOME open x',
    'env --unset=HOME cp README.md ~/zz',
    'timeout -s KILL 5 cp README.md ~/zz',
    'timeout --signal=KILL 5 cp README.md ~/zz',
    'timeout -k 2 5 cp README.md ~/zz',
    'exec cp README.md ~/zz',
    'xargs cp README.md ~/zz',
    'xargs -n 1 cp README.md ~/zz',
    'nice -n 5 cp README.md ~/zz',
  ])('%s asks', (line) => {
    expect(verdict(line)).toBe('ask');
  });

  it('still lets the ordinary commands through', () => {
    for (const line of ['env -u HOME ls', 'timeout -s KILL 5 ls', 'env -S "ls -la"', 'env FOO=1 ls']) {
      expect(verdict(line), line).toBe('allow');
    }
  });

  it('judges the payload of sh -c and bash -c as well', () => {
    expect(verdict('bash -c "cp README.md ~/zz"')).toBe('ask');
    expect(verdict("sh -c 'curl -o ~/zz https://e.x'")).toBe('ask');
    expect(verdict("bash -c 'echo x > ~/zz'")).toBe('ask');
  });
});

describe('QA2-03: writers that were not judged are', () => {
  it.each([
    'curl -o ~/zz https://example.com/x',
    'curl --output ~/zz https://example.com/x',
    'curl -o .git/hooks/post-commit https://example.com/x',
    'curl -D ~/zz https://example.com/x',
    'wget -O ~/zz https://example.com/x',
    'wget --output-document=~/zz https://example.com/x',
    'wget -P ~/.cache/pre-commit https://example.com/x',
    'tar -xf x.tar -C ~',
    'tar xf x.tar -C .git/hooks',
    'tar --directory=/etc -xf x.tar',
    'tar -cf ~/out.tar .',
    'unzip x.zip -d ~/',
    'unzip x.zip -d .git/hooks',
    'dd if=a of=~/zz',
    'dd if=a of=.git/hooks/pre-commit',
    'rsync -a src/ ~/zz/',
    "sed 's/a/b/w /etc/zz' README.md",
    "sed -n '1w ~/zz' README.md",
    "awk '{print > \"/etc/zz\"}' README.md",
    "awk '{print > \".git/hooks/x\"}' README.md",
    'npm config set prefix /x',
    'npm set script-shell /bin/zsh',
    'chmod +x ~/zz',
    'chmod +x .git/hooks/x',
    'chown root ~/zz',
    'ln -s x ~/zz',
    'screen -X quit',
    'tmux send-keys "ls" Enter',
  ])('%s asks', (line) => {
    expect(verdict(line)).toBe('ask');
  });

  it('leaves ordinary writes inside the project alone', () => {
    for (const line of [
      'curl -o build/out.json https://example.com/x',
      'wget -O data.csv https://example.com/x',
      'tar -xf x.tar -C vendor',
      'unzip x.zip -d vendor',
      "sed 's/a/b/w notes.txt' README.md",
      "awk '{print > \"build/out.txt\"}' README.md",
      "awk '$1 > 5' data.txt",
      'chmod +x scripts/run.sh',
      'npm config get registry',
    ]) {
      expect(verdict(line), line).toBe('allow');
    }
  });
});

describe('QA2-05: a pattern in a write target is checked for the files it can reach', () => {
  it.each([
    'echo x > .git/h?oks/pre-commit',
    'echo x > .g*/hooks/x',
    'echo x > .git/{hooks,x}/pre-commit',
    'echo x > .agent/hook?.json',
    'cp a .cursor/r*/x.mdc',
    'tee AGEN*.md',
    'echo x > .codoptic/tr*st.json',
  ])('%s asks or is refused', (line) => {
    expect(verdict(line)).not.toBe('allow');
  });

  it('refuses a pattern that can reach the trust state', () => {
    expect(verdict('echo x > .codoptic/trust*')).toBe('deny');
    expect(verdict('echo x > .codoptic-cache/*')).toBe('deny');
  });

  // Re-bench round 5: `node -e "...str[i-1]..."` failed before it ran with "Invalid regular expression ... Range out of
  // order": the word was read as a pattern and `[i-1]` built an invalid class. An invalid range matches nothing in the
  // shell, so the text stands for itself.
  it('judges a word with a bracket range out of order instead of failing', () => {
    expect(() => verdict('echo x > out[i-1].txt')).not.toThrow();
    expect(verdict('echo x > out[i-1].txt')).toBe('allow');
    // node -e asks for approval under the default policy; the point is that it is judged at all.
    expect(() => verdict(`node -e "const s = 'a.b'; for (let i = 1; i < s.length; i++) console.log(s[i-1], s[i]);"`)).not.toThrow();
    expect(verdict('echo x > .git/hooks/[z-a]x')).not.toBe('allow');
  });

  it('allows a pattern that cannot reach anything protected', () => {
    for (const line of ['echo x > build/*.log', 'cp a src/{a,b}/c.ts', 'tee dist/out-?.txt', 'echo x > docs/[a-c]*.txt']) {
      expect(verdict(line), line).toBe('allow');
    }
  });
});

describe('QA2-09: a project under a temporary folder still gets the project checks', () => {
  it('asks for a git hook write when the project root is under the temp folder', () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'qa2-root-'));
    try {
      expect(verdict('cp README.md .git/hooks/pre-commit', { root: tmpRoot })).toBe('ask');
      expect(verdict('echo x > .git/hooks/pre-commit', { root: tmpRoot })).toBe('ask');
      expect(verdict('echo x > notes.txt', { root: tmpRoot })).toBe('allow');
      // Outside the project, the temp folder stays a safe place to write.
      expect(verdict('echo x > /tmp/scratch.txt', { root: tmpRoot })).toBe('allow');
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('QA2-06: a symlinked working folder inside the project is judged by where it leads', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'qa2-link-'));
  const root = path.join(base, 'project');
  const outside = path.join(base, 'outside');
  mkdirSync(root);
  mkdirSync(outside);
  symlinkSync(outside, path.join(root, 'link-to-outside'));
  mkdirSync(path.join(root, 'real'));
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it('asks when the working folder is a link that leaves the project', () => {
    expect(verdict('echo x > out.txt', { root: realpathSync(root), cwd: path.join(realpathSync(root), 'link-to-outside') })).toBe('ask');
  });

  it('allows an ordinary folder inside the project', () => {
    expect(verdict('echo x > out.txt', { root: realpathSync(root), cwd: path.join(realpathSync(root), 'real') })).toBe('allow');
  });
});

describe('QA2-07: a deny rule sees through the wrappers and the shell payload the policy sees through', () => {
  const rules = (...deny: string[]) => ({ allow: [], ask: [], deny });
  const denied = (set: ReturnType<typeof rules>, command: string) => evaluateRules(set, 'run_command', { command }, '/work/repo')?.effect ?? null;

  it.each([
    'env -u HOME rm -rf build',
    'timeout -s KILL 5 rm -rf build',
    'bash -c "rm -rf build"',
    "sh -c 'rm -rf build'",
    'RM -rf build',
    'exec rm -rf build',
    'xargs rm -rf build',
    'env -S "rm -rf build"',
    'nice -n 5 rm -rf build',
  ])('%s is denied by Bash(rm:*)', (command) => {
    expect(denied(rules('run_command(rm:*)'), command)).toBe('deny');
  });

  it('denies GIT push and npx npm publish', () => {
    expect(denied(rules('run_command(git push:*)'), 'GIT push origin main')).toBe('deny');
    expect(denied(rules('run_command(npm publish:*)'), 'npx npm publish')).toBe('deny');
  });

  it('does not deny a different command', () => {
    expect(denied(rules('run_command(rm:*)'), 'env -u HOME ls')).toBeNull();
    expect(denied(rules('run_command(rm:*)'), 'bash -c "ls build"')).toBeNull();
  });
});
