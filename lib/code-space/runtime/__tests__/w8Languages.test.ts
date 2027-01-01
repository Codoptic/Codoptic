import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkVerdict, independentRound, uncheckedBeside, unverifiedLanguages } from '../independentTests/round';
import { rerunFor } from '../flakyTests';
import { checksFor } from '../tryEvidence';
import type { TerminalCommand } from '../terminalPolicy';

// Round six, D6 F8, F10 and F13: the independent check names the languages it cannot call, flaky re-runs follow Go, Cargo and
// Playwright output, and the fast checks find pnpm, yarn, bun and Python-only or nested projects.

const entry = (afterContent: string) => ({ afterContent, beforeContent: '', existedBefore: false, deleted: false });

let dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  dirs = [];
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'w8-lang-'));
  dirs.push(root);
  for (const [name, body] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), body, 'utf8');
  }
  return root;
}

describe('the independent check says which languages it could not call (F8)', () => {
  it('names Go and Rust by name, and leaves ordinary prose out', () => {
    expect(unverifiedLanguages(['server/main.go', 'src/lib.rs', 'README.md', 'docs/a.txt'])).toEqual(['Go', 'Rust']);
    expect(unverifiedLanguages(['src/app.ts'])).toEqual([]);
  });

  it('a Go-only change gets the language named, and the work is not called unsettled', async () => {
    const ledger = new Map([['server/main.go', entry('package main\n\nfunc Add(a, b int) int { return a + b }\n')]]);
    const state = await independentRound({ ledger, root: '/nonexistent', autonomy: 'auto', personSaid: [], agreedPoints: [], emit: () => undefined, emitRuntime: async () => undefined, runId: 'r' } as never, { session: {} as never, prompt: 'Add an Add function' });
    expect(state?.result.status).toBe('no_runner');
    expect(checkVerdict(state, 0)).toEqual({ kind: 'not_checkable', reason: 'not checked: Go' });
    expect(checkVerdict(state, 3)).toEqual({ kind: 'not_checkable', reason: 'not checked: Go' });
  });

  it('names every language left out, in one line', async () => {
    const ledger = new Map([['main.go', entry('package main\n')], ['src/lib.rs', entry('fn main() {}\n')]]);
    const state = await independentRound({ ledger, root: '/nonexistent', autonomy: 'auto', personSaid: [], agreedPoints: [], emit: () => undefined, emitRuntime: async () => undefined, runId: 'r' } as never, { session: {} as never, prompt: 'Build it' });
    expect(checkVerdict(state, 0)).toEqual({ kind: 'not_checkable', reason: 'not checked: Go, Rust' });
  });
});

describe('flaky tests are re-run for Go, Cargo and Playwright (F10)', () => {
  it('re-runs the failed Go tests by name, in one command', () => {
    const output = '--- FAIL: TestAdd (0.00s)\n    --- FAIL: TestAdd/negative (0.00s)\n    --- FAIL: TestSub (0.00s)\nFAIL\texample.com/m/pkg\t0.01s\n';
    const go: TerminalCommand = { kind: 'test', command: 'go', args: ['test', './...'], reason: 'Go module validation is available.', timeoutMs: 180_000 };
    const rerun = rerunFor(go, output);
    expect(rerun?.targets).toEqual(['TestAdd', 'TestSub']);
    expect(rerun?.alone.args).toEqual(['test', '-count=1', '-run', '^(?:TestAdd|TestSub)$', './...']);
  });

  it('re-runs one failed Cargo test exactly, and names no re-run when several failed', () => {
    const cargo: TerminalCommand = { kind: 'test', command: 'cargo', args: ['test'], reason: 'Rust crate validation is available.', timeoutMs: 180_000 };
    expect(rerunFor(cargo, 'test tests::adds ... FAILED\n')?.alone.args).toEqual(['test', '--', '--exact', 'tests::adds']);
    expect(rerunFor(cargo, 'test a::one ... FAILED\ntest b::two ... FAILED\n')).toBeNull();
  });

  it('re-runs a failed Playwright spec file', () => {
    const output = 'Running 2 tests\n\n  1) [chromium] › tests/login.spec.ts:3:5 › login › works\n\n  1 failed\n';
    const pw: TerminalCommand = { kind: 'e2e', command: 'npx', args: ['playwright', 'test'], reason: 'e2e', timeoutMs: 180_000 };
    const rerun = rerunFor(pw, output);
    expect(rerun?.targets).toEqual(['tests/login.spec.ts']);
    expect(rerun?.alone.args).toEqual(['playwright', 'test', 'tests/login.spec.ts']);
  });

  it('keeps vitest and pytest as they were', () => {
    const npm: TerminalCommand = { kind: 'test', command: 'npm', args: ['run', 'test'], reason: 'tests', timeoutMs: 180_000 };
    expect(rerunFor(npm, 'FAIL src/a.test.ts > x\n')?.alone.args).toEqual(['run', 'test', '--', 'src/a.test.ts']);
    expect(rerunFor({ ...npm, command: 'python3', args: ['-m', 'pytest'] }, 'FAILED tests/test_x.py::test_one - boom\n')?.targets).toEqual(['tests/test_x.py']);
  });
});

describe('the fast checks are found in more kinds of project (F13)', () => {
  it('runs pytest in a Python-only project', async () => {
    const root = await project({ 'pyproject.toml': '[project]\nname = "x"\n', 'tests/test_a.py': 'def test_a():\n    assert True\n' });
    expect(checksFor(root)).toEqual([expect.objectContaining({ name: 'tests', command: 'python3', args: ['-m', 'pytest', '-q'] })]);
  });

  it('uses pnpm when the project has a pnpm lock file', async () => {
    const root = await project({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }), 'pnpm-lock.yaml': 'lockfileVersion: 9\n' });
    expect(checksFor(root)[0]).toMatchObject({ command: 'pnpm', args: ['run', 'test', '--silent'] });
  });

  it('uses yarn and bun from their lock files', async () => {
    const yarn = await project({ 'package.json': JSON.stringify({ scripts: { test: 'jest' } }), 'yarn.lock': '' });
    const bun = await project({ 'package.json': JSON.stringify({ scripts: { test: 'bun test' } }), 'bun.lockb': '' });
    expect(checksFor(yarn)[0]?.command).toBe('yarn');
    expect(checksFor(bun)[0]?.command).toBe('bun');
  });

  it('finds the package in a monorepo folder and runs it there', async () => {
    const root = await project({ 'web/package.json': JSON.stringify({ scripts: { test: 'vitest run', lint: 'eslint .' } }), 'web/src/a.ts': '' });
    const found = checksFor(root);
    expect(found.map((check) => check.name)).toEqual(['tests', 'lint']);
    expect(found.every((check) => check.cwd === 'web')).toBe(true);
  });
});

describe('a mixed change names the part that was not checked (point 2)', () => {
  const passed = { status: 'passed', points: [], held: [], faults: [], open: [], probes: {}, outputs: {} } as never;
  it('names Go next to a TypeScript result', () => {
    expect(uncheckedBeside(passed, ['src/a.ts'], ['src/a.ts', 'pkg/x.go'])).toBe('not checked: Go');
  });
  it('says nothing when the Go bench itself checked the Go code', () => {
    expect(uncheckedBeside(passed, ['pkg/x.go'], ['pkg/x.go'])).toBeNull();
  });
  it('an ordinary TypeScript change is left as it was', () => {
    expect(uncheckedBeside(passed, ['src/a.ts'], ['src/a.ts', 'README.md'])).toBeNull();
  });
});
