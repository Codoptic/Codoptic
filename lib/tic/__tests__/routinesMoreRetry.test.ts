/** Background turns retry once after a model failure, and only when the failed attempt changed nothing. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers/types';
import { RETRY_WAIT } from '../routines';
import { runRoutine } from '../service';
import { firstTic } from '../store';
import type { Routine } from '../types';

const hooks = vi.hoisted(() => ({ run: null as null | (() => Promise<AssistantTurn>) }));

vi.mock('../model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model')>();
  return {
    ...actual,
    localSession: async () => null,
    ticModel: () => async () => {
      if (!hooks.run) throw new Error('no fake model set');
      return hooks.run();
    },
  };
});
vi.mock('../connectors/mcp', () => ({
  mcpTools: async () => [],
  serverCatalogue: async () => ({ built: [], failed: 0, remote: 0, waiting: 0, details: [] }),
  offerFrom: () => ({ tools: [], summary: [], details: [] }),
  appTools: async () => [],
}));
// Learning runs a little after a turn on its own timer; it is not what these tests check.
vi.mock('../learn', () => ({ scheduleLearning: () => undefined }));
vi.mock('@/lib/remote/push', () => ({ pushToPhones: async () => 0 }));

const savedDir = process.env.CODOPTIC_STATE_DIR;
let dir: string;
let id: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-retry-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  RETRY_WAIT.ms = 0;
  id = (await firstTic()).id;
  hooks.run = null;
});

afterEach(async () => {
  RETRY_WAIT.ms = 20_000;
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
});

const brief = (): Routine => ({ id: 'r_brief', kind: 'brief', title: 'Morning brief', instruction: 'Brief me', timing: { kind: 'daily', time: '07:30' }, enabled: true, createdAt: 0, nextAt: null, failures: 0 });

describe('a background turn that fails in the model', () => {
  it('is tried once more and then runs', async () => {
    const calls = vi.fn<() => Promise<AssistantTurn>>()
      .mockRejectedValueOnce(new Error('model down'))
      .mockResolvedValueOnce({ text: 'Good morning.', toolCalls: [], stopReason: 'end_turn' });
    hooks.run = calls;
    expect(await runRoutine(id, brief())).toEqual({ outcome: 'ran' });
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it('is tried only once: a second failure is recorded as failed', async () => {
    const calls = vi.fn<() => Promise<AssistantTurn>>().mockRejectedValue(new Error('model down'));
    hooks.run = calls;
    expect(await runRoutine(id, brief())).toEqual({ outcome: 'failed', note: 'Tic could not finish it.' });
    expect(calls).toHaveBeenCalledTimes(2);
  });
});
