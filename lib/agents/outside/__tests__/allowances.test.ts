// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const told = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/lib/alerts/service', () => ({ alertAllowance: told }));
import { knownAllowance, noteAllowance } from '../allowances';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'allowances-')); vi.stubEnv('CODOPTIC_STATE_DIR', dir); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(dir, { recursive: true, force: true }); });

it('keeps the newest of each window and tells the person once at 80% and once at 100%', async () => {
  const resetsAt = 1_800_000_000_000;
  const at = (usedPercent: number, readAt: number, name = '5 hours') => noteAllowance('codex', { plan: 'plus', windows: [{ name, usedPercent, resetsAt }], readAt });
  await at(20, 1, 'Week');
  await at(50, 2);
  await at(83, 3);
  await at(85, 4);
  expect(told).toHaveBeenCalledTimes(1);
  expect(told).toHaveBeenLastCalledWith({ agent: 'Codex', window: '5 hours', level: 80, usedPercent: 83, resetsAt });
  await at(100, 5);
  await at(10, 4);
  expect(told).toHaveBeenCalledTimes(2);
  expect(knownAllowance('codex')?.windows.map((window) => [window.name, window.usedPercent])).toEqual([['5 hours', 100], ['Week', 20]]);
  expect(JSON.parse(await readFile(path.join(dir, '_outside', 'allowances.json'), 'utf8')).allowances.codex.windows).toHaveLength(2);
});
