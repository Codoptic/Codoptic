import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CompletionEvidence, isValidationCommand, workspaceHasValidation } from '../completionEvidence';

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
  it('nudges once after an edit with no passing check, then lets the model finish', async () => {
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
    const evidence = new CompletionEvidence();
    evidence.noteEdit();
    expect(await evidence.check(dir)).toMatch(/no test, typecheck, lint or build has passed/);
    expect(await evidence.check(dir)).toBeNull();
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

  it('does not nudge when there is nothing to run or nothing was edited', async () => {
    const evidence = new CompletionEvidence();
    expect(await evidence.check(dir)).toBeNull();
    evidence.noteEdit();
    expect(await evidence.check(dir)).toBeNull();
  });
});
