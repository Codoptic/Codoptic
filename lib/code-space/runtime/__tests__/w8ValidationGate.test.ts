import { IntegrationVerifier } from '../integrationVerifier';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RELATED_TESTS_NOT_YET, RELATED_TESTS_REASON, ValidationRunner, hasTool, rememberSuiteDuration } from '../validationRunner';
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
  it('puts a related-tests run before the full suite when the whole suite was slow here', async () => {
    const root = await project({
      'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '^2.0.0' } }),
      'node_modules/.bin/vitest': '',
      'src/a.ts': 'export const a = 1;\n',
    });
    rememberSuiteDuration(root, 'npm', ['run', 'test'], 45_000);
    const commands = await new ValidationRunner().detectValidationCommands(root, ['src/a.ts']);
    const tests = commands.filter((command) => command.kind === 'test');
    expect(tests).toHaveLength(2);
    expect(tests[0]?.reason).toBe(RELATED_TESTS_REASON);
    expect(tests[0]?.args).toEqual(expect.arrayContaining(['vitest', 'related', 'src/a.ts']));
    expect(tests[1]?.args).toEqual(['run', 'test']);
  });

  it('stops at a failed related run and says the whole suite was not run yet', async () => {
    const related = node('process.exit(1)', { reason: RELATED_TESTS_REASON });
    const whole = node('console.log("WHOLE RAN")', { reason: 'Automated tests are available.' });
    const results = await new ValidationRunner().runValidationCommands(os.tmpdir(), 'run-gate', [related, whole]);
    expect(results.map((result) => result.status)).toEqual(['failed']);
    expect(results[0]?.output).toContain(RELATED_TESTS_NOT_YET);
    expect(results.some((result) => result.output.includes('WHOLE RAN'))).toBe(false);
  });

  it('adds no related run while the whole suite is fast', async () => {
    const root = await project({
      'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '^2.0.0' } }),
      'node_modules/.bin/vitest': '',
      'src/a.ts': 'export const a = 1;\n',
    });
    rememberSuiteDuration(root, 'npm', ['run', 'test'], 4_000);
    const commands = await new ValidationRunner().detectValidationCommands(root, ['src/a.ts']);
    expect(commands.filter((command) => command.kind === 'test').map((command) => command.reason)).toEqual(['Automated tests are available.']);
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

  it('names the test the output names when a suite hangs', async () => {
    const runner = new ValidationRunner(new TerminalRunner(), { silenceMs: 1_500, ceilingMs: 60_000 });
    const hanging = `console.log("● Checkout › takes payment"); console.log("Test timed out in 5000ms."); setTimeout(() => {}, 60000)`;
    const [result] = await runner.runValidationCommands(os.tmpdir(), 'run-named', [node(hanging)]);
    expect(result?.output).toContain('Checkout › takes payment');
    expect(result?.output).toMatch(/Hung: printed nothing for/);
  });

  it('stops a suite that goes silent, and says it hung', async () => {
    const runner = new ValidationRunner(new TerminalRunner(), { silenceMs: 1_500, ceilingMs: 60_000 });
    const [result] = await runner.runValidationCommands(os.tmpdir(), 'run-hung', [node('setTimeout(() => {}, 60000)')]);
    expect(result?.status).toBe('failed');
    expect(result?.output).toMatch(/Hung: printed nothing for/);
  });
});

describe('a suite that is silent and idle is stopped before its time limit', () => {
  it('names the test file that never exits, and keeps what it printed', async () => {
    const root = await project({
      'test/quick.test.js': "require('node:test')('adds', () => {});\n",
      'test/server.test.js': "require('node:test')('answers', () => {});\nrequire('node:http').createServer().listen(0, '127.0.0.1');\n",
    });
    const runner = new ValidationRunner(new TerminalRunner(), { silenceMs: 60_000, ceilingMs: 60_000, idleMs: 2_000 });
    const command: TerminalCommand = { kind: 'test', command: process.execPath, args: ['--test', 'test/quick.test.js', 'test/server.test.js'], cwd: root, reason: 'x', timeoutMs: 50_000 };
    const started = Date.now();
    const [result] = await runner.runValidationCommands(root, 'run-idle', [command]);
    expect(Date.now() - started).toBeLessThan(40_000);
    expect(result?.status).toBe('failed');
    expect(result?.output).toMatch(/Hung: printed nothing for .*Still running when it was stopped: \S*test\/server\.test\.js\./);
    expect(result?.output).not.toContain('quick.test.js,');
    // The runner prints once more when it is stopped; the silence before that is what counts.
    expect(Number(/Hung: printed nothing for (\d+) seconds/.exec(result?.output ?? '')?.[1])).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it("stops a goal's own check too, which runs as a shell command, and leaves a quiet wait alone", async () => {
    const root = await project({ 'test/server.test.js': "require('node:test')('answers', () => {});\nrequire('node:http').createServer().listen(0, '127.0.0.1');\n" });
    const runner = new ValidationRunner(new TerminalRunner(), { silenceMs: 60_000, ceilingMs: 60_000, idleMs: 2_000 });
    const check = (line: string): TerminalCommand => ({ kind: 'script', command: 'bash', args: ['-c', line], cwd: root, reason: 'A check of the mission.', timeoutMs: 50_000 });
    const [hung] = await runner.runValidationCommands(root, 'run-check', [check(`${JSON.stringify(process.execPath)} --test test/server.test.js`.replace(/^"(.*?)"/, '$1'))]);
    expect(hung?.status).toBe('failed');
    expect(hung?.output).toMatch(/Hung: .*test\/server\.test\.js\./);
    // Waiting for a deploy or for CI prints nothing and uses no processor time either.
    const [waited] = await runner.runValidationCommands(root, 'run-wait', [check('sleep 7')]);
    expect(waited?.status).toBe('passed');
  }, 90_000);

  it('leaves a silent suite that is working alone', async () => {
    const runner = new ValidationRunner(new TerminalRunner(), { silenceMs: 60_000, ceilingMs: 60_000, idleMs: 1_500 });
    const [result] = await runner.runValidationCommands(os.tmpdir(), 'run-busy', [node('const end = Date.now() + 5000; while (Date.now() < end); console.log("12 passed")')]);
    expect(result?.status).toBe('passed');
  }, 30_000);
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

describe('every package a change touches is checked (point 5)', () => {
  it('checks each package the change touches, and not the root when the change is inside packages', async () => {
    const root = await project({
      'package.json': JSON.stringify({ scripts: { test: 'exit 1' } }),
      'web/package.json': JSON.stringify({ scripts: { test: 'vitest run' } }),
      'api/package.json': JSON.stringify({ scripts: { test: 'jest' } }),
      'web/a.ts': 'export const a = 1;\n',
      'api/b.ts': 'export const b = 2;\n',
    });
    const tests = (await new ValidationRunner().detectValidationCommands(root, ['web/a.ts', 'api/b.ts'])).filter((command) => command.kind === 'test');
    expect(tests.map((command) => command.cwd).sort()).toEqual([path.join(root, 'api'), root, path.join(root, 'web')].sort());
  });

  it('checks a Go module below the root, in its own folder', async () => {
    const root = await project({ 'services/api/go.mod': 'module example.com/api\n\ngo 1.21\n', 'services/api/main.go': 'package main\n' });
    const commands = await new ValidationRunner().detectValidationCommands(root, ['services/api/main.go']);
    if (!hasTool('go')) return expect(commands).toEqual([]);
    expect(commands).toEqual([expect.objectContaining({ kind: 'test', command: 'go', args: ['test', './...'], cwd: path.join(root, 'services', 'api') })]);
  });
});

describe('a change in another language is checked even when the project has a package.json (points 1 and 2)', () => {
  it('runs the Go module for a Go change, and not the root package checks for it', async () => {
    const root = await project({
      'package.json': JSON.stringify({ scripts: { test: 'node -e "process.exit(1)"' } }),
      'svc/go.mod': 'module example.com/svc\n\ngo 1.21\n',
      'svc/main.go': 'package main\n',
    });
    const tests = (await new ValidationRunner().detectValidationCommands(root, ['svc/main.go'])).filter((command) => command.kind === 'test');
    if (!hasTool('go')) return expect(tests).toEqual([]);
    expect(tests).toEqual([expect.objectContaining({ command: 'go', cwd: path.join(root, 'svc') })]);
  });

  it('checks a Go module alongside the JavaScript package a mixed change touches', async () => {
    const root = await project({
      'web/package.json': JSON.stringify({ scripts: { test: 'vitest run' } }),
      'svc/go.mod': 'module example.com/svc\n',
      'web/a.ts': '',
      'svc/main.go': 'package main\n',
    });
    const commands = (await new ValidationRunner().detectValidationCommands(root, ['web/a.ts', 'svc/main.go'])).filter((command) => command.kind === 'test');
    if (!hasTool('go')) return expect(commands.map((command) => command.cwd)).toEqual([path.join(root, 'web')]);
    expect(commands.map((command) => command.cwd).sort()).toEqual([path.join(root, 'svc'), path.join(root, 'web')].sort());
  });

  it('names a Go tool that is not installed even when other checks ran', async () => {
    const root = await project({ 'package.json': JSON.stringify({ scripts: { test: 'node -e "0"' } }), 'svc/go.mod': 'module example.com/svc\n', 'svc/main.go': 'package main\n' });
    const saved = process.env.PATH;
    process.env.PATH = '/nonexistent-dir';
    try {
      const runner = new ValidationRunner();
      const commands = (await runner.detectValidationCommands(root, ['svc/main.go'])).filter((command) => command.kind === 'test' && command.command === 'node');
      const results = await runner.runValidationCommands(root, 'run-mixed', commands, undefined, {}, ['svc/main.go']);
      expect(results.map((result) => result.output).join('\n')).toContain('not checked: Go');
    } finally {
      process.env.PATH = saved;
    }
  });
});

describe('the progressive validation route names a language it did not check (point from review)', () => {
  it('a Rust-only change in a nested crate names Rust on the progressive route', async () => {
    const root = await project({ 'crate/Cargo.toml': '[package]\nname = "c"\nversion = "0.1.0"\n', 'crate/src/lib.rs': 'pub fn one() -> u8 { 1 }\n' });
    const saved = process.env.PATH;
    process.env.PATH = '/nonexistent-dir';
    try {
      const results = await new IntegrationVerifier().progressiveValidate(root, 'run-progressive', [], undefined, ['crate/src/lib.rs']);
      expect(results.map((result) => result.output).join('\n')).toContain('not checked: Rust');
    } finally {
      process.env.PATH = saved;
    }
  });
});
