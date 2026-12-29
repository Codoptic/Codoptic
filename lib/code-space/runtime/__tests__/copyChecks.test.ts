import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runProjectChecks } from '../copyChecks';

// Real commands in throwaway folders: a passing check, a failing one with its last lines kept, a failure the target branch already
// has (not a reason to hold), a command that needs the person's OK (never run before it is named), and a stop.
let dir: string;
let copy: string;
let project: string;
const sh = (script: string) => ({ kind: 'test' as const, command: 'sh', args: ['-c', script], reason: 'test' });
const tip = 'abc123';

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'copy-checks-'));
  copy = path.join(dir, 'copy');
  project = path.join(dir, 'project');
  await mkdir(copy);
  await mkdir(project);
  await writeFile(path.join(copy, 'a.txt'), 'x\n');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the project checks in a copy', () => {
  it('says so when the project has no checks, and only syntax was looked at', async () => {
    const outcome = await runProjectChecks(copy, ['a.txt'], { root: project, approved: [], commands: [] }, tip);
    expect(outcome).toEqual({ status: 'none', note: 'No checks found; only syntax was checked' });
  });

  it('fails with the last lines of the output when a check fails and the target branch passes it', async () => {
    // The failure is only in the copy (it has bad.txt), so the target branch passes the same command.
    const script = 'if [ -f bad.txt ]; then i=0; while [ $i -lt 30 ]; do echo line $i; i=$((i+1)); done; echo "FAIL  a.test.ts"; exit 1; fi';
    await writeFile(path.join(copy, 'bad.txt'), 'x\n');
    const outcome = await runProjectChecks(copy, ['a.txt'], { root: project, approved: [], commands: [sh(script)] }, tip);
    expect(outcome.status).toBe('failed');
    if (outcome.status !== 'failed') throw new Error('expected a failure');
    expect(outcome.lines).toHaveLength(20);
    expect(outcome.lines.at(-1)).toBe('FAIL  a.test.ts');
  });

  it('does not hold a copy for a failure the target branch already has', async () => {
    const failing = 'echo "FAIL  old.test.ts"; exit 1';
    const outcome = await runProjectChecks(copy, ['a.txt'], { root: project, approved: [], commands: [sh(failing)] }, tip);
    expect(outcome).toMatchObject({ status: 'preexisting' });
  });

  it('never runs a command that needs approval until the person names it, then runs it', async () => {
    const marker = path.join(copy, 'junk');
    await mkdir(marker);
    const risky = { kind: 'test' as const, command: 'rm', args: ['-rf', 'junk'], reason: 'clean' };
    const asked = await runProjectChecks(copy, ['a.txt'], { root: project, approved: [], commands: [risky] }, tip);
    expect(asked).toEqual({ status: 'needs_approval', command: 'rm -rf junk', key: 'rm -rf junk' });
    await expect(import('node:fs/promises').then((fs) => fs.stat(marker))).resolves.toBeTruthy();
    const ran = await runProjectChecks(copy, ['a.txt'], { root: project, approved: ['rm -rf junk'], commands: [risky] }, tip);
    expect(ran).toMatchObject({ status: 'passed' });
    await expect(import('node:fs/promises').then((fs) => fs.stat(marker))).rejects.toThrow();
  });

  it('stops when told to, and reports which command was stopped', async () => {
    const controller = new AbortController();
    controller.abort();
    const outcome = await runProjectChecks(copy, ['a.txt'], { root: project, approved: [], commands: [sh('echo hi')], signal: controller.signal }, tip);
    expect(outcome).toEqual({ status: 'stopped', command: 'sh -c echo hi' });
  });
});
