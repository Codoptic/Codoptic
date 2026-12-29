import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CompletionEvidence, isTestPath, isValidationCommand, workspaceHasValidation } from '../completionEvidence';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-evidence-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('isValidationCommand', () => {
  it.each(['npm test', 'npx vitest run src/a.test.ts', 'npx tsc --noEmit', 'python3 -m pytest', 'cargo test', 'go test ./...', 'node --test a.test.mjs', 'npm run build'])('accepts %s', (command) => {
    expect(isValidationCommand(command)).toBe(true);
  });
  it.each(['ls -la', 'git status', 'cat package.json', 'node scripts/seed.js'])('rejects %s', (command) => {
    expect(isValidationCommand(command)).toBe(false);
  });
});

describe('workspaceHasValidation', () => {
  it('is false for an empty folder and for the npm placeholder test script', async () => {
    expect(await workspaceHasValidation(dir)).toBe(false);
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
    expect(await workspaceHasValidation(dir)).toBe(false);
  });
  it('is true for a real script or a tsconfig', async () => {
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
    expect(await workspaceHasValidation(dir)).toBe(true);
  });
});

describe('CompletionEvidence', () => {
  it('sends a completion back twice after an unchecked edit, then lets it through and says what was not checked (F2)', async () => {
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
    const evidence = new CompletionEvidence();
    evidence.noteEdit();
    expect(await evidence.check(dir)).toMatch(/no test, typecheck, lint or build has passed/);
    expect(evidence.uncheckedReason()).toBeNull();
    expect(await evidence.check(dir)).toMatch(/no test, typecheck, lint or build has passed/);
    expect(await evidence.check(dir)).toBeNull();
    expect(evidence.uncheckedReason()).toMatch(/no test, typecheck, lint or build has passed since/);
    evidence.noteValidationPassed();
    expect(evidence.uncheckedReason()).toBeNull();
  });

  it('does not ask for a check where the run may not run one', async () => {
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
    const evidence = new CompletionEvidence();
    evidence.noteEdit();
    expect(await evidence.check(dir, false)).toBeNull();
  });

  it('accepts a completion once a check passed after the last edit, and again after a new edit', async () => {
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
    const evidence = new CompletionEvidence();
    evidence.noteEdit();
    evidence.noteValidationPassed();
    expect(await evidence.check(dir)).toBeNull();
    evidence.noteEdit();
    expect(await evidence.check(dir)).not.toBeNull();
  });

  it('does not ask for a check after edits to documentation alone (re-bench sys15 ran the whole build for SPEC.md)', async () => {
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', build: 'vite build' } }));
    const evidence = new CompletionEvidence();
    evidence.noteEdit(['SPEC.md']);
    evidence.noteEdit(['docs/guide.md', 'docs/shot.png']);
    expect(await evidence.check(dir)).toBeNull();
    evidence.noteEdit(['README.md', 'src/app.ts']);
    expect(await evidence.check(dir)).toMatch(/no test, typecheck, lint or build has passed/);
  });

  it('does not nudge when there is nothing to run or nothing was edited', async () => {
    const evidence = new CompletionEvidence();
    expect(await evidence.check(dir)).toBeNull();
    evidence.noteEdit();
    expect(await evidence.check(dir)).toBeNull();
  });
});

describe('test paths', () => {
  it('recognises test paths across conventions', () => {
    for (const file of ['test/a.mjs', 'src/__tests__/a.ts', 'a.test.ts', 'a.spec.js', 'pkg/a_test.go', 'tests/test_a.py', 'test_a.py']) expect(isTestPath(file)).toBe(true);
    for (const file of ['src/latest.ts', 'src/contest/a.ts']) expect(isTestPath(file)).toBe(false);
  });
});

describe('gated command and unknown tool guidance', () => {
  it('points an inline script at a file and a shell alias at run_command', async () => {
    const { gatedCommandMessage, unknownToolMessage } = await import('../toolExecutor');
    expect(gatedCommandMessage('node', ['-e', 'console.log(1)'])).toMatch(/create_files/);
    expect(gatedCommandMessage('rm', ['-rf', 'x'])).toMatch(/gated by terminal policy/);
    expect(unknownToolMessage('bash')).toMatch(/run_command/);
  });
});
