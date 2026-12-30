// @vitest-environment node
/** The picture program's script travels inside the app: the shipped copy equals the Python file, and it is written where a built copy can run it. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { materialiseRunnerScript } from '../runnerScript';
import { ZIMAGE_RUNNER_SOURCE } from '../zimageRunnerSource';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('the picture program script', () => {
  it('the shipped copy is the same as zimageRunner.py, so a build carries the script it runs', () => {
    expect(ZIMAGE_RUNNER_SOURCE).toBe(readFileSync(path.join(__dirname, '..', 'zimageRunner.py'), 'utf8'));
  });

  it('is written to the media folder for a run from any folder, and rewritten when it differs', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'runner-ship-'));
    roots.push(root);
    const dir = path.join(root, 'media', 'local-runner');
    const target = materialiseRunnerScript(dir);
    expect(readFileSync(target, 'utf8')).toBe(ZIMAGE_RUNNER_SOURCE);
    writeFileSync(target, 'old');
    expect(materialiseRunnerScript(dir)).toBe(target);
    expect(readFileSync(target, 'utf8')).toBe(ZIMAGE_RUNNER_SOURCE);
  });
});
