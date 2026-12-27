import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findRea, REA_SIZE_MB, runRea } from '../rea';
import { tempState } from './fixtures';

let state: { dir: string; cleanup: () => void };

const envWith = (PATH: string): NodeJS.ProcessEnv => ({ ...process.env, PATH });
let bin: string;

beforeEach(() => {
  state = tempState();
  bin = mkdtempSync(path.join(os.tmpdir(), 'codoptic-rea-bin-'));
});

afterEach(() => state.cleanup());

/** A stand-in `rea` on a temporary PATH. It is a test fixture, not REA. */
function fakeRea(script: string): void {
  const file = path.join(bin, 'rea');
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
}

describe('finding REA', () => {
  it('says plainly when REA is missing, names the size, and does not download', () => {
    const located = findRea(envWith('/nonexistent-dir'));
    expect(located.found).toBe(false);
    if (!located.found) {
      expect(located.message).toMatch(/not installed/);
      expect(located.message).toContain(`about ${REA_SIZE_MB} MB`);
      expect(located.message).toMatch(/does not download it/);
    }
  });

  it('finds an executable rea on PATH', () => {
    fakeRea('echo "{}"');
    const located = findRea(envWith(bin));
    expect(located).toMatchObject({ found: true, via: 'path', bin: path.join(bin, 'rea') });
  });

  it('finds the copy in the Codoptic tools folder', () => {
    const dir = path.join(state.dir, 'tools', 'rea', 'node_modules', '.bin');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'rea'), '#!/bin/sh\necho "{}"\n');
    chmodSync(path.join(dir, 'rea'), 0o755);
    expect(findRea(envWith('/nonexistent-dir'))).toMatchObject({ found: true, via: 'codoptic-tools' });
  });
});

describe('running one REA command', () => {
  it('refuses a command that is not on the allow list, without running anything', async () => {
    fakeRea('echo "{\\"ran\\": true}"');
    const result = await runRea({ command: 'capture-browser-scenario' }, envWith(bin));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/not an allowed REA command/);
  });

  it('refuses flags and shell-looking arguments by shape', async () => {
    fakeRea('echo "{}"');
    const result = await runRea({ command: 'analyze-javascript-application', args: ['--output=/tmp/x'] }, envWith(bin));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/no flags/);
  });

  it('returns the JSON it prints, with credentials redacted, and passes arguments without a shell', async () => {
    fakeRea('echo "{\\"args\\": \\"$*\\", \\"key\\": \\"sk-abcdefghijklmnopqrstuvwxyz\\"}"');
    const result = await runRea({ command: 'analyze-javascript-application', args: ['/abs/app; rm -rf x'] }, envWith(bin));
    expect(result.ok).toBe(true);
    const json = result.json as { args: string; key: string };
    expect(json.args).toContain('analyze-javascript-application /abs/app; rm -rf x --json');
    expect(json.key).not.toContain('sk-abcdef');
  });

  it('stops a command that runs past its time limit', async () => {
    fakeRea('sleep 5; echo "{}"');
    const result = await runRea({ command: 'audit-release-exposure', args: ['/abs/app'], timeoutMs: 1000 }, envWith(`${bin}:/bin:/usr/bin`));
    expect(result.timedOut).toBe(true);
    expect(result.ok).toBe(false);
  }, 15_000);

  it('reports a missing REA rather than trying to install it', async () => {
    const result = await runRea({ command: 'analyze-javascript-application', args: ['/abs/app'] }, envWith('/nonexistent-dir'));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/does not download it/);
  });
});
