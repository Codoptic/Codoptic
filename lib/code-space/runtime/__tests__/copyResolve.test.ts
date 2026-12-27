import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askToResolveCopy } from '../copyResolve';
import { finishSessionCopy, startSessionCopy } from '../sessionCopy';

let dir: string;
let project: string;
const saved = process.env.CODOPTIC_STATE_DIR;

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}
const commitFile = (file: string, text: string, message: string) => {
  writeFileSync(path.join(project, file), text);
  git(project, ['add', file]);
  git(project, ['commit', '-q', '-m', message]);
};

beforeEach(() => {
  // Under the working folder: the path guard refuses the system temp folder for runs.
  dir = mkdtempSync(path.join(process.cwd(), '.tmp-copy-resolve-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  project = path.join(dir, 'project');
  mkdirSync(project);
  git(project, ['init', '-q', '-b', 'main']);
  commitFile('app.txt', 'one\ntwo\nthree\n', 'base');
});

afterEach(() => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** A conversation's run that changes app.txt in its copy and saves it, then main changes the same line. */
function conflictingCopy(sessionId: string): string {
  const started = startSessionCopy(project, sessionId);
  if (!started.ok) throw new Error(started.reason);
  writeFileSync(path.join(started.copy.path, 'app.txt'), 'one\nFROM COPY\nthree\n');
  const ended = finishSessionCopy(project, started.copy);
  expect(ended.problem).toBeUndefined();
  commitFile('app.txt', 'one\nFROM MAIN\nthree\n', 'main edits the same line');
  return started.copy.branch;
}

describe('sending a conversation to resolve its conflicts on its branch', () => {
  it('wakes the conversation with the conflicting files, and changes nothing in the project folder', async () => {
    const branch = conflictingCopy('sess-conflict');
    const headBefore = git(project, ['rev-parse', 'HEAD']);
    const woken: Array<{ sessionId: string; runId: string; message: string }> = [];
    const result = await askToResolveCopy(project, 'sess-conflict', {
      latest: async () => 'run-7',
      wake: async (sessionId, runId, message) => {
        woken.push({ sessionId, runId, message });
        return 'started';
      },
    });
    expect(result).toEqual({ ok: true });
    expect(woken).toHaveLength(1);
    expect(woken[0]).toMatchObject({ sessionId: 'sess-conflict', runId: 'run-7' });
    expect(woken[0]!.message).toContain('app.txt');
    expect(woken[0]!.message).toContain(`Merge main into ${branch}`);
    expect(woken[0]!.message).toContain('Never force-push');
    expect(woken[0]!.message).toContain('merges it from their card');
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(readFileSync(path.join(project, 'app.txt'), 'utf8')).toBe('one\nFROM MAIN\nthree\n');
  });

  it('sends nothing when the copy no longer conflicts', async () => {
    const started = startSessionCopy(project, 'sess-clean');
    if (!started.ok) throw new Error(started.reason);
    writeFileSync(path.join(started.copy.path, 'new.txt'), 'x\n');
    finishSessionCopy(project, started.copy);
    let woke = false;
    const result = await askToResolveCopy(project, 'sess-clean', { latest: async () => 'run-1', wake: async () => { woke = true; return 'started'; } });
    expect(result.ok).toBe(false);
    expect(woke).toBe(false);
  });

  it('sends nothing, and says so, when the conversation has no earlier run to continue', async () => {
    conflictingCopy('sess-norun');
    let woke = false;
    const result = await askToResolveCopy(project, 'sess-norun', { latest: async () => null, wake: async () => { woke = true; return 'started'; } });
    expect(result.ok).toBe(false);
    expect(woke).toBe(false);
  });
});
