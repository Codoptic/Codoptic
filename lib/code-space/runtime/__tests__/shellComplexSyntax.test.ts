import { describe, expect, it } from 'vitest';
import { programName } from '../shell/argv';
import { decodeAnsiCQuotes } from '../shell/ansiC';
import { decideShellCommand } from '../shell/policy';

// QA pass 3, QA3-01 to QA3-07: three rounds in a row found new shell syntax the policy could not model. The sandbox is
// the boundary; the policy must fail safe on what it cannot read. Syntax it does not model is "unjudged": with the sandbox
// running it runs (the sandbox contains its writes), apart from a launcher, which asks; with no sandbox it asks.

const root = process.cwd();
const verdict = (line: string, sandboxActive: boolean) => decideShellCommand(line, { root, sandboxActive }).verdict;

describe('a name the file system folds is judged as the program it runs', () => {
  it('folds case and compatibility forms: CP, ſed (U+017F), the Kelvin sign', () => {
    expect(programName('CP')).toBe('cp');
    expect(programName('/usr/bin/ſed')).toBe('sed');
    expect(programName('\u212Aill')).toBe('kill');
  });

  it('judges ſed on an instruction file as sed (QA3-02)', () => {
    expect(verdict('ſed -i s/a/b/ AGENTS.md', false)).toBe('ask');
  });
});

describe('ANSI-C and translated quoting is decoded before the line is read (QA3-01)', () => {
  it('turns $\'cp\' into a quoted cp, and decodes escapes', () => {
    expect(decodeAnsiCQuotes("$'cp' a b")).toBe("'cp' a b");
    expect(decodeAnsiCQuotes("$'\\x63\\x70' a")).toBe("'cp' a");
    expect(decodeAnsiCQuotes("$'a\\nb'")).toBe("'a\nb'");
    expect(decodeAnsiCQuotes("$'it\\'s'")).toBe("'it'\\''s'");
    expect(decodeAnsiCQuotes('$"cp" a')).toBe('"cp" a');
  });

  it('leaves $\' inside single or double quotes alone, because it is not special there', () => {
    expect(decodeAnsiCQuotes("echo '$\\'x'")).toBe("echo '$\\'x'");
    expect(decodeAnsiCQuotes('echo "$\'x\'"')).toBe('echo "$\'x\'"');
  });

  it('judges a decoded write outside the project', () => {
    expect(verdict("$'cp' README.md ~/zz", false)).toBe('ask');
    expect(verdict("$'cp' README.md ~/zz", true)).toBe('ask');
    expect(verdict("$'\\x63\\x70' README.md ~/zz", false)).toBe('ask');
  });

  it('a launcher in disguise asks even with a sandbox', () => {
    expect(verdict("$'open' x.command", true)).toBe('ask');
    expect(verdict("$'open' x.command", false)).toBe('ask');
  });
});

describe('syntax the policy does not model is unjudged (QA3-04 to QA3-07)', () => {
  const unjudged = [
    'f(){ cp "$@"; }; f a ~/x',
    'function f { cp "$@"; }; f a ~/x',
    '. ./s.sh',
    'source ./s.sh',
    'env -C /tmp cp a b',
    'env --chdir=/tmp cp a b',
    'setsid cp a ~/x',
    'gtimeout 5 cp a ~/x',
    'busybox cp a ~/x',
    'flock /tmp/l cp a ~/x',
    'script -q /dev/null cp a ~/x',
    "npx sh -c 'cp a ~/x'",
    'parallel cp ::: a',
  ];
  it('asks with no sandbox running', () => {
    for (const line of unjudged) expect(verdict(line, false), line).toBe('ask');
  });

  it('runs with a sandbox running, because the sandbox contains what it writes', () => {
    for (const line of unjudged) expect(verdict(line, true), line).toBe('allow');
  });

  it('still asks for a launcher behind an unmodelled runner, with or without a sandbox', () => {
    for (const line of ['setsid open x.command', 'gtimeout 5 osascript -e "beep"', 'f(){ open "$1"; }; f x', 'busybox launchctl load x']) {
      expect(verdict(line, true), line).toBe('ask');
      expect(verdict(line, false), line).toBe('ask');
    }
  });

  it('judges ordinary commands the same either way', () => {
    for (const sandboxActive of [false, true]) {
      expect(verdict('npm test', sandboxActive)).toBe('allow');
      expect(verdict('cp a b', sandboxActive)).toBe('allow');
      expect(verdict('cp a ~/x', sandboxActive)).toBe('ask');
    }
  });
});
