// Round six review, point 3 (scaled). A call handed to the job board at the hand-off point is ended by a stop of its run:
// the server gets the cancel, the next call to the same server works, and no job of the run is left running.
// The hand-off is scaled to 200 ms here instead of two minutes. The server is the fixture, a real process.

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backgroundJobsOfRun, getBackgroundJob, resetBackgroundJobs, stopJobsOf } from '../backgroundJobs';
import { invokeMcp } from '../tools/integrationTools';
import type { CodeAgentContext } from '../tools/context';
import type { ToolCall } from '@/lib/agent/providers';
import type { StdioServerSpec } from '../mcp/configFile';
import { McpSession } from '../mcp/session';

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
let state: string;
let saved: string | undefined;
beforeEach(async () => {
  state = await mkdtemp(path.join(os.tmpdir(), 'codoptic-bgstop-'));
  saved = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
  resetBackgroundJobs();
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(state, { recursive: true, force: true });
});

async function until(check: () => Promise<boolean> | boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('a stop of the run ends a call on the job board', () => {
  it('the server gets the cancel, the next call works, and no job of the run keeps running', async () => {
    const log = path.join(state, 'fixture.jsonl');
    const spec = { name: 'docs', scope: 'project', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: 'slow-answer', FIXTURE_DELAY_MS: '600000', FIXTURE_LOG: log }, timeoutMs: 30_000, timeoutDefaulted: true } as StdioServerSpec;
    const session = new McpSession(spec);
    await session.start();
    try {
      const ctx = {
        runId: 'run-stop',
        mcp: {
          // As the manager does: a stop or a failure comes back as an answer with its code, not as a throw.
          invoke: (_name: string, input: unknown, options: { signal?: AbortSignal; onProgress?: (report: unknown) => void }) =>
            session.callTool('echo', input as Record<string, unknown>, { signal: options.signal, onProgress: options.onProgress }).catch((error: Error & { code?: string }) => ({ text: error.message, isError: true, code: error.code })),
        },
        emitRuntime: async () => undefined,
      } as unknown as CodeAgentContext;
      const call = { id: 'c9', name: 'mcp__docs__echo', input: { text: 'slow' } } as unknown as ToolCall;

      const result = await invokeMcp({} as never, call, ctx, 200, async () => undefined);
      const jobId = /job (job:\S+);/.exec(result.content)?.[1] ?? '';
      expect(jobId).toMatch(/^job:/);
      expect(backgroundJobsOfRun('run-stop').filter((job) => !job.done)).toHaveLength(1);

      expect(stopJobsOf('run-stop')).toBe(1);
      await until(() => getBackgroundJob(jobId)?.done === true);
      expect(getBackgroundJob(jobId)).toMatchObject({ done: true, stopped: true });
      expect(backgroundJobsOfRun('run-stop').filter((job) => !job.done)).toHaveLength(0);

      await until(async () => (await readFile(log, 'utf8').catch(() => '')).includes('"event":"cancelled"'));

      const next = await session.callTool('ping', {}, {});
      expect(next.text).toBe('pong');
    } finally {
      await session.close();
    }
  }, 20_000);
});

describe('a call that fails without an answer still ends its job', () => {
  it('the job is marked finished with a failure, so it does not stay running on the board', async () => {
    const ctx = {
      runId: 'run-fail',
      mcp: { invoke: () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('boom')), 50)) },
      emitRuntime: async () => undefined,
    } as unknown as CodeAgentContext;
    const call = { id: 'c10', name: 'mcp__docs__echo', input: {} } as unknown as ToolCall;
    const result = await invokeMcp({} as never, call, ctx, 10, async () => undefined);
    const jobId = /job (job:\S+);/.exec(result.content)?.[1] ?? '';
    await until(() => getBackgroundJob(jobId)?.done === true);
    expect(getBackgroundJob(jobId)).toMatchObject({ done: true, exitCode: 1 });
    expect(backgroundJobsOfRun('run-fail').filter((job) => !job.done)).toHaveLength(0);
  });
});
