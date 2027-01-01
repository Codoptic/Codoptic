// @vitest-environment node
/** A person's message does not wait behind a check-in: the check-in stops, and runs again at its next time. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers/types';
import { liveOf } from '../live';
import { runRoutine, say } from '../service';
import { firstTic, readThread } from '../store';
import type { Routine } from '../types';

const hooks = vi.hoisted(() => ({ asked: 0 }));

vi.mock('../model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model')>();
  return {
    ...actual,
    localSession: async () => null,
    // The first call is the check-in's: it answers only by being stopped, as a slow model would.
    ticModel: () => async (_messages: unknown, _tools: unknown, _facts: unknown, signal?: AbortSignal): Promise<AssistantTurn> => {
      if (++hooks.asked > 1) return { text: 'Here I am.', toolCalls: [], stopReason: 'end_turn' };
      return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    },
  };
});
vi.mock('../connectors/mcp', () => ({
  mcpTools: async () => [],
  serverCatalogue: async () => ({ built: [], failed: 0, remote: 0, waiting: 0, details: [] }),
  offerFrom: () => ({ tools: [], summary: [], details: [] }),
  appTools: async () => [],
}));
vi.mock('../learn', () => ({ scheduleLearning: () => undefined }));
vi.mock('@/lib/remote/push', () => ({ pushToPhones: async () => 0 }));

const savedDir = process.env.CODOPTIC_STATE_DIR;
let dir: string;
let id: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-aside-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  id = (await firstTic()).id;
  hooks.asked = 0;
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
});

const checkin = (): Routine => ({ id: 'r_checkin', kind: 'checkin', title: 'Check-in', instruction: 'Look around', timing: { kind: 'daily', time: '07:30' }, enabled: true, createdAt: 0, nextAt: null, failures: 0 });

describe('a message sent while a check-in runs', () => {
  it('is answered at once, and the check-in is skipped rather than failed or stopped by the person', async () => {
    const run = runRoutine(id, checkin());
    await vi.waitFor(() => expect(hooks.asked).toBe(1), { timeout: 10_000 });
    expect(liveOf(id)?.via).toBe('checkin');
    expect(await say(id, 'Are you there?', 'mac')).toEqual({ queued: true });
    expect(await run).toEqual({ outcome: 'skipped', note: 'You wrote to Tic, so this check-in stood aside.' });
    await vi.waitFor(async () => expect((await readThread(id)).some((entry) => entry.role === 'tic' && entry.text === 'Here I am.')).toBe(true), { timeout: 10_000 });
    expect((await readThread(id)).filter((entry) => entry.role === 'note')).toEqual([]);
  });
});
