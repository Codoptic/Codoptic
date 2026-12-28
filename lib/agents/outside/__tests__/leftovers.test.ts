import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { noteProgram, stopLeftoverPrograms } from '../leftovers';

const before = process.env.CODOPTIC_STATE_DIR;
let state: string;
beforeEach(() => { state = mkdtempSync(path.join(os.tmpdir(), 'leftovers-')); process.env.CODOPTIC_STATE_DIR = state; });
afterEach(() => { if (before === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = before; rmSync(state, { recursive: true, force: true }); });

const sleeper = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
const gone = (child: ReturnType<typeof sleeper>) => new Promise<NodeJS.Signals | null>((resolve) => child.once('exit', (_code, signal) => resolve(signal)));
const noteOf = (pid: number) => path.join(state, 'outside-processes', `${pid}.json`);
/** A process id no system hands out, standing for a Codoptic that has gone. */
const DEAD = 2_000_000_000;

describe('programs left behind by a Codoptic that died', () => {
  it('stops one whose Codoptic has gone, and forgets it', async () => {
    const child = sleeper();
    const ended = gone(child);
    await noteProgram(child.pid!, () => true);
    writeFileSync(noteOf(child.pid!), JSON.stringify({ ...JSON.parse(readFileSync(noteOf(child.pid!), 'utf8')), server: DEAD }));
    expect(await stopLeftoverPrograms()).toBe(1);
    expect(await ended).toBe('SIGKILL');
    expect(existsSync(noteOf(child.pid!))).toBe(false);
  });

  it('leaves this Codoptic’s own programs running', async () => {
    const child = sleeper();
    await noteProgram(child.pid!, () => true);
    expect(await stopLeftoverPrograms()).toBe(0);
    expect(child.exitCode).toBeNull();
    process.kill(-child.pid!, 'SIGKILL');
  });

  it('never stops a process that only reuses the number', async () => {
    const child = sleeper();
    await noteProgram(child.pid!, () => true);
    writeFileSync(noteOf(child.pid!), JSON.stringify({ pid: child.pid, started: 'Mon Jan  1 00:00:00 2001', server: DEAD }));
    expect(await stopLeftoverPrograms()).toBe(0);
    expect(() => process.kill(child.pid!, 0)).not.toThrow();
    expect(existsSync(noteOf(child.pid!))).toBe(false);
    process.kill(-child.pid!, 'SIGKILL');
  });
});
