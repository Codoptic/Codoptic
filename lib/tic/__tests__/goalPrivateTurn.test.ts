// @vitest-environment node
/**
 * A goal that starts in a clean conversation and then reads private data on a later turn: from that read on, every model
 * call and every check of the goal is on the local model. The cloud model is never asked after the read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { useStateDir } from './adversary-harness';

const { log, script, verdicts } = vi.hoisted(() => ({
  log: [] as string[],
  script: [] as { text: string; toolCalls: { id: string; name: string; input: Record<string, unknown> }[]; stopReason: string }[],
  verdicts: [] as { met: boolean; reason: string }[],
}));

vi.mock('@/lib/agent/providers', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/agent/providers')>();
  return {
    ...real,
    chatTurnWithToolsStream: async function* (session: { name: string }) {
      const next = script.shift() ?? { text: 'Nothing more to do.', toolCalls: [], stopReason: 'end_turn' };
      log.push(`${session.name}:model`);
      for (const call of next.toolCalls) log.push(`tool:${call.name}`);
      yield { type: 'final', turn: next };
    },
  };
});

vi.mock('@/lib/code-space/runtime/goalJudge', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/code-space/runtime/goalJudge')>();
  return {
    ...real,
    judgeGoal: vi.fn(async (session: { name: string }) => {
      log.push(`${session.name}:judge`);
      return verdicts.shift() ?? { met: false, reason: 'Not yet.' };
    }),
  };
});

vi.mock('../model', async (importOriginal) => {
  const real = await importOriginal<typeof import('../model')>();
  return {
    ...real,
    cloudSession: vi.fn(async () => ({ name: 'cloud', endpoint: 'https://cloud.example.test/v1' })),
    localSession: vi.fn(async () => ({ name: 'local', endpoint: 'http://127.0.0.1:5999/v1' })),
  };
});

import { startGoal } from '../service';
import { firstTic } from '../store';
import { listJobs } from '../jobs';

useStateDir();

describe('a goal that reads private data on a later turn', () => {
  let folder = '';
  let previous: string | undefined;
  beforeEach(async () => {
    log.length = 0;
    script.length = 0;
    verdicts.length = 0;
    previous = process.env.CODOPTIC_TIC_FILES;
    folder = await mkdtemp(path.join(os.tmpdir(), 'tic-files-'));
    process.env.CODOPTIC_TIC_FILES = folder;
    await mkdir(folder, { recursive: true });
    // The person's own file, which Tic did not make: reading it makes the conversation private.
    await writeFile(path.join(folder, 'owner.md'), 'Private: my tax file number is in this note.');
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.CODOPTIC_TIC_FILES;
    else process.env.CODOPTIC_TIC_FILES = previous;
  });

  it('makes no cloud call after the private read, neither for the turn nor for the check', async () => {
    script.push({ text: 'I have looked at the plan.', toolCalls: [], stopReason: 'end_turn' });
    script.push({ text: '', toolCalls: [{ id: 't1', name: 'file_read', input: { path: 'owner.md' } }], stopReason: 'tool_use' });
    script.push({ text: 'I read the note.', toolCalls: [], stopReason: 'end_turn' });
    verdicts.push({ met: false, reason: 'Not yet.' }, { met: true, reason: 'The note was read.' });

    const tic = await firstTic();
    await startGoal(tic.id, 'the owner.md note has been read');

    const job = await waitForEnd(tic.id);
    expect(job.state).toBe('done');

    const read = log.indexOf('tool:file_read');
    expect(read).toBeGreaterThan(-1);
    const afterRead = log.slice(read + 1);
    expect(afterRead.filter((line) => line.startsWith('cloud'))).toEqual([]);
    expect(afterRead).toContain('local:judge');
    // Before the read, the clean conversation was checked on the cloud model as before.
    expect(log.slice(0, read)).toContain('cloud:judge');
  });
});

async function waitForEnd(ticId: string) {
  const until = Date.now() + 60_000;
  for (;;) {
    const job = (await listJobs(ticId)).at(-1)!;
    if (!['running', 'queued', 'waiting'].includes(String(job.state)) || Date.now() > until) return job;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
