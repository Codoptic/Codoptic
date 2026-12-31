import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentProcess, askProgram, findProgram } from '../process';

let dir: string;
beforeEach(async () => void (dir = await mkdtemp(path.join(os.tmpdir(), 'outside-'))));
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});
const program = async (code: string) => {
  const file = path.join(dir, 'agent.mjs');
  await writeFile(file, code);
  return { command: process.execPath, args: [file], cwd: dir };
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("another agent's program", () => {
  it('is read a line at a time, answers what is written to it, and is given none of the keys', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-not-real');
    const seen: unknown[] = [];
    const child = new AgentProcess({
      ...(await program(`process.stdout.write('hello\\n{"a":'); setTimeout(() => process.stdout.write('1}\\n{"broken\\n'), 20);
        process.stdin.on('data', (text) => { console.log(JSON.stringify({ got: JSON.parse(text), key: process.env.OPENAI_API_KEY ?? null })); process.exit(3); });`)),
      onLine: (value) => {
        seen.push(value);
        if (seen.length === 1) child.write({ hi: true });
      },
    });
    expect(await child.ended).toBe(3);
    expect(seen).toEqual([{ a: 1 }, { got: { hi: true }, key: null }]);
  });

  it('is stopped with everything it started, also when it ignores being asked', async () => {
    let pids: number[] = [];
    const child = new AgentProcess({
      ...(await program(`import { spawn } from 'node:child_process'; process.on('SIGTERM', () => process.exit(0));
        const other = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
        other.stdout.once('data', () => console.log(JSON.stringify([process.pid, other.pid]))); setInterval(() => {}, 1000);`)),
      onLine: (value) => void (pids = value as number[]),
    });
    await vi.waitFor(() => expect(pids).toHaveLength(2), { timeout: 5_000 });
    await child.stop();
    await child.stop();
    await vi.waitFor(() => expect(pids.map(alive)).toEqual([false, false]), { timeout: 5_000 });
  }, 15_000);

  it('that is not there ends at once and says so', async () => {
    const child = new AgentProcess({ command: path.join(dir, 'none'), args: [], cwd: dir, onLine: () => undefined });
    expect(await child.ended).toBeNull();
    expect(child.errors).toContain('ENOENT');
    expect(await findProgram(['no-such-agent-anywhere'])).toBeNull();
    expect(await findProgram(['no-such-agent-anywhere', process.execPath])).toBe(process.execPath);
    expect(await askProgram(process.execPath, ['-p', '1+1'])).toMatchObject({ code: 0, out: '2\n' });
  });
});

describe('a program that ends and leaves something running', () => {
  it('has ended all the same, and what it left goes too', async () => {
    let left = 0;
    const child = new AgentProcess({
      ...(await program(`import { spawn } from 'node:child_process';
        const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
        process.stdout.write(JSON.stringify([other.pid]) + '\\n', () => process.exit(4));`)),
      onLine: (value) => void ([left = 0] = value as number[]),
    });
    expect(await child.ended).toBe(4);
    await vi.waitFor(() => expect(alive(left)).toBe(false));
  });
});

describe('a program that quits on its own and left a child with no pipe', () => {
  // Audit A3 (orphan leak): with no pipe held, `close` came at once and the exit timer returned early, so the child was never stopped.
  it('leaves nothing running once it has ended', async () => {
    let child: number | undefined;
    const agent = new AgentProcess({
      ...(await program(`import { spawn } from 'node:child_process';
        const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
        process.stdout.write(JSON.stringify([other.pid]) + '\\n', () => process.exit(0));`)),
      onLine: (value) => void ([child] = value as number[]),
    });
    expect(await agent.ended).toBe(0);
    await vi.waitFor(() => expect(child).toBeGreaterThan(1), { timeout: 5_000 });
    await vi.waitFor(() => expect(alive(child!)).toBe(false), { timeout: 5_000 });
  }, 15_000);
});
