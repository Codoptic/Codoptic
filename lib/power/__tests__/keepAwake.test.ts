import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));

let dir: string;
const kills: string[] = [];
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'awake-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  vi.stubEnv('CODOPTIC_TEST_AWAKE', '1');
  kills.length = 0;
  spawn.mockReset().mockImplementation((_command: string, args: string[]) => ({ once: () => undefined, kill: () => void kills.push(args[0]!) }));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe.runIf(process.platform === 'darwin')('keeping the Mac awake', () => {
  it('lasts while any run works, always by default, and follows the setting at once', async () => {
    const { awakeMode, keepAwake, setAwakeMode } = await import('../keepAwake');
    expect(awakeMode()).toBe('always');
    const [one, two] = [keepAwake('one'), keepAwake('two')];
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]![1]).toEqual(['-i', '-w', String(process.pid)]);
    one();
    expect(kills).toEqual([]);
    setAwakeMode('mains');
    expect(kills).toEqual(['-i']);
    expect(spawn.mock.calls[1]![1][0]).toBe('-s');
    setAwakeMode('off');
    expect(kills).toEqual(['-i', '-s']);
    setAwakeMode('always');
    two();
    two();
    expect(kills).toEqual(['-i', '-s', '-i']);
    expect(spawn).toHaveBeenCalledTimes(3);
  });
});
