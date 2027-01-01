import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RELATED_TESTS_REASON, ValidationRunner } from '../validationRunner';
import { TerminalRunner } from '../terminalRunner';
import type { TerminalCommand } from '../terminalPolicy';

// Round six, D6 F11, F12 and F13 (the gate): related tests run first, then the whole suite once; a suite that still prints is not
// stopped as hung; a project's own nested Python folder is checked; a missing toolchain is named, not silently skipped.

let dirs: string[] = [];
let savedState: string | undefined;
beforeEach(() => {
  savedState = process.env.CODOPTIC_STATE_DIR;
});
afterEach(async () => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
  process.env.PATH = process.env.PATH; // eslint-safe no-op: PATH is restored per test below
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  dirs = [];
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'w8-gate-'));
  dirs.push(root);
  process.env.CODOPTIC_STATE_DIR = path.join(root, '.state');
  for (const [name, body] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), body, 'utf8');
  }
  return root;
}

const node = (script: string, extra: Partial<TerminalCommand> = {}): TerminalCommand => ({ kind: 'test', command: 'node', args: ['-e', script], reason: 'a test', timeoutMs: 1_000, ...extra });

describe('related tests run first, then the whole suite once (F11)', () => {
  it('puts a related-tests run before the full suite for a changed source file', async () => {
    const root = await project({
      'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '^2.0.0' } }),
      'node_modules/.bin/vitest': '',
      'src/a.ts': 'export const a = 1;\n',
    });
    const commands = await new ValidationRunner().detectValidationCommands(root, ['src/a.ts']);
    const tests = commands.filter((command) => command.kind === 'test');
    expect(tests).toHaveLength(2);
    expect(tests[0]?.reason).toBe(RELATED_TESTS_REASON);
    expect(tests[0]?.args).toEqual(expect.arrayContaining(['vitest', 'related', 'src/a.ts']));
    expect(tests[1]?.args).toEqual(['run', 'test']);
  });

  it('runs the whole suite even when the related run fails', async () => {
    const related = node('process.exit(1)', { reason: RELATED_TESTS_REASON });
    const whole = node('console.log("all passed")', { reason: 'Automated tests are available.' });
    const results = await new ValidationRunner().runValidationCommands(os.tmpdir(), 'run-gate', [related, whole]);
    expect(results.map((result) => result.status)).toEqual(['failed', 'passed']);
  });

  it('adds no related run when the changes are only tests or prose', async () => {
    const root = await project({
      'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '^2.0.0' } }),
      'node_modules/.bin/vitest': '',
      'docs/notes.md': 'x\n',
    });
    const commands = await new ValidationRunner().detectValidationCommands(root, ['docs/notes.md']);
    expect(commands.filter((command) => command.kind === 'test').map((command) => command.reason)).toEqual(['Automated tests are available.']);
  });
});

describe('a slow suite that still prints is not called hung (F12)', () => {
  it('lets a suite past its time limit finish while it keeps printing', async () => {
    const runner = new ValidationRunner(new TerminalRunner(), { silenceMs: 1_500, ceilingMs: 60_000 });
    const printing = `let i = 0; const t = setInterval(() => { console.log("tick " + i); if (++i >= 10) { clearInterval(t); console.log("12 passed"); } }, 300)`;
    const [result] = await runner.runValidationCommands(os.tmpdir(), 'run-slow', [node(printing)]);
    expect(result?.status).toBe('passed');
    expect(result?.output).not.toMatch(/Stopped at the time limit|Hung/);
    expect(result?.output).toContain('12 passed');
  });

  it('stops a suite that goes silent, and says it hung', async () => {
    const runner = new ValidationRunner(new TerminalRunner(), { silenceMs: 1_500, ceilingMs: 60_000 });
    const [result] = await runner.runValidationCommands(os.tmpdir(), 'run-hung', [node('setTimeout(() => {}, 60000)')]);
    expect(result?.status).toBe('failed');
    expect(result?.output).toMatch(/Hung: printed nothing for/);
  });
});

describe('checks are found in nested Python folders and a missing toolchain is named (F13)', () => {
  it('checks a Python package in a folder below the root', async () => {
    const root = await project({ 'backend/pyproject.toml': '[project]\nname = "api"\n', 'backend/app.py': 'x = 1\n' });
    const commands = await new ValidationRunner().detectValidationCommands(root, ['backend/app.py']);
    expect(commands).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'test', command: 'python3', args: ['-m', 'pytest'], cwd: path.join(root, 'backend') })]));
  });

  it('names the language whose tool is not installed, instead of an empty pass', async () => {
    const root = await project({ 'go.mod': 'module example.com/m\n', 'main.go': 'package main\n' });
    const saved = process.env.PATH;
    process.env.PATH = '/nonexistent-dir';
    try {
      const commands = await new ValidationRunner().detectValidationCommands(root, ['main.go']);
      expect(commands).toEqual([]);
      const [result] = await new ValidationRunner().runValidationCommands(root, 'run-go', commands, undefined, {}, ['main.go']);
      expect(result?.output).toContain('not checked: Go');
    } finally {
      process.env.PATH = saved;
    }
  });
});
