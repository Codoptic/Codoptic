import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { isOutage, isPermanentQuota } from '../goalJudge';
import { TerminalRunner } from '../terminalRunner';
import { waitForJob } from '../backgroundJobs';
import { loadSessionThread, saveSessionThread } from '../sessionThreadStore';
import { createGoal, loadGoal } from '../goalStore';
import { CodeAgentLoop } from '../codeAgentLoop';
import type { AgentRuntimeRequest } from '../run/schemas';

// Durability of a run that lasts days: long output keeps its end, a quiet foreground command moves to the background,
// a session thread is never dropped, a goal keeps no pictures, and a quota refusal is not waited on as an outage.

let stateDir = '';
const savedEnv = { state: process.env.CODOPTIC_STATE_DIR, threads: process.env.CODE_SPACE_SESSION_THREAD_DIR };

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'durable-run-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  delete process.env.CODE_SPACE_SESSION_THREAD_DIR;
});

afterEach(async () => {
  if (savedEnv.state === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedEnv.state;
  if (savedEnv.threads !== undefined) process.env.CODE_SPACE_SESSION_THREAD_DIR = savedEnv.threads;
  await rm(stateDir, { recursive: true, force: true });
});

describe('a long command keeps the end of its output', () => {
  it('keeps the start and the end when the output passes the buffer, and says what was left out', async () => {
    // Past the 12 MiB head by more than the 64,000 character tail, so something is left out however the pipe splits the chunks.
    const runner = new TerminalRunner();
    const script = "process.stdout.write('START-MARK\\n'); process.stdout.write('a'.repeat(12_800_000)); process.stdout.write('\\nEND-MARK FAILED 3 tests\\n');";
    const result = await runner.run({ kind: 'shell', command: process.execPath, args: ['-e', script], cwd: stateDir, reason: 'test', timeoutMs: 60_000 } as never, stateDir, undefined, { sandbox: false });
    expect(result.output).toContain('START-MARK');
    expect(result.output).toContain('END-MARK FAILED 3 tests');
    expect(result.output).toMatch(/characters left out of the middle/);
  }, 60_000);
});

describe('a quiet foreground command moves to the background early', () => {
  it('hands over after the quiet period instead of waiting for the time limit', async () => {
    const runner = new TerminalRunner();
    const controller = new AbortController();
    const handed: string[] = [];
    const started = Date.now();
    const result = await runner.runStreaming(
      { kind: 'shell', command: '/bin/sh', args: ['-c', 'echo ready; sleep 8'], cwd: stateDir, reason: 'server', timeoutMs: 1_000, maxTimeoutMs: 600_000 } as never,
      stateDir,
      undefined,
      controller.signal,
      {
        sandbox: false,
        detachOnTimeout: { maxTotalMs: 30_000, onDetach: (output) => handed.push(output), onFinish: () => undefined },
        detachWhenQuiet: { afterMs: 200, quietMs: 200 },
      },
    );
    // Past the time limit too: the early hand-over must not be repeated when the limit would have fired.
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    controller.abort();
    expect(result.detached).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(handed).toHaveLength(1);
    expect(handed[0]).toContain('ready');
  }, 20_000);

  it('leaves a command that keeps printing where it is', async () => {
    const runner = new TerminalRunner();
    const result = await runner.runStreaming(
      { kind: 'shell', command: '/bin/sh', args: ['-c', 'for i in 1 2 3 4 5; do echo $i; sleep 0.1; done'], cwd: stateDir, reason: 'loop', timeoutMs: 60_000, maxTimeoutMs: 600_000 } as never,
      stateDir,
      undefined,
      undefined,
      { sandbox: false, detachOnTimeout: { maxTotalMs: 30_000, onDetach: () => undefined, onFinish: () => undefined }, detachWhenQuiet: { afterMs: 50, quietMs: 300 } },
    );
    expect(result.detached).toBeUndefined();
    expect(result.status).toBe('passed');
  }, 20_000);
});

it('leaves a command that prints nothing yet but is working, such as tests piped through tail', async () => {
  // Linux `ps` counts processor time in whole seconds, so a shorter window can read a busy process as idle on a loaded runner.
  const result = await new TerminalRunner().runStreaming(
    { kind: 'shell', command: '/bin/sh', args: ['-c', `${process.execPath} -e "const end = Date.now() + 8000; while (Date.now() < end); console.log('12 passed')" | tail -5`], cwd: stateDir, reason: 'tests', timeoutMs: 60_000, maxTimeoutMs: 600_000 } as never,
    stateDir,
    undefined,
    undefined,
    { sandbox: false, detachOnTimeout: { maxTotalMs: 30_000, onDetach: () => undefined, onFinish: () => undefined }, detachWhenQuiet: { afterMs: 300, quietMs: 3_000 } },
  );
  expect(result.detached).toBeUndefined();
  expect(result.output).toContain('12 passed');
}, 20_000);

describe('a job that is no longer kept', () => {
  it('is reported as gone, not as finished with output', async () => {
    expect(await waitForJob('job:never-started', 0, 10)).toBe('gone');
  });
});

describe('the session thread', () => {
  it('is kept under the state folder and is not dropped when it is large', async () => {
    const big = 'y'.repeat(7 * 1024 * 1024);
    const messages: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'do it' }];
    const pendingChanges = [{ path: 'src/big.ts', beforeContent: big, existedBefore: true }];
    await saveSessionThread({ sessionId: 'sess-big', root: stateDir, messages, savedAt: Date.now(), turns: 1, pendingChanges });
    const loaded = await loadSessionThread('sess-big', stateDir);
    expect(loaded?.pendingChanges?.[0]?.path).toBe('src/big.ts');
    const files = await readdir(path.join(stateDir, '_session-threads')).catch(() => [] as string[]);
    expect(files.length).toBe(1);
  });
});

describe('a goal record', () => {
  it('keeps no pictures, as a run record does not', async () => {
    const request = {
      sessionId: 'sess-pic', projectRoot: stateDir, projectName: 'p', messages: [{ role: 'user', content: 'look' }], mode: 'code', model: 'test', providerId: 'openai',
      apiKey: 'sk-test-secret-value', openTabs: [], toolBudget: 10, autonomy: 'full_access_local', attachments: [],
      images: [{ mimeType: 'image/png', data: 'AAAA' }],
    } as unknown as AgentRuntimeRequest;
    await createGoal({ condition: 'it looks right', maxMs: 60_000, root: stateDir, request });
    const goal = await loadGoal('sess-pic');
    expect(goal).not.toBeNull();
    expect(goal).not.toHaveProperty('request.images');
  });
});

describe('quota refusals', () => {
  it('is a permanent refusal, not an outage to wait out', () => {
    const quota = Object.assign(new Error('insufficient_quota: you exceeded your current quota'), { status: 429 });
    expect(isPermanentQuota(quota)).toBe(true);
    expect(isOutage(quota)).toBe(false);
  });

  it('still waits out an ordinary rate limit', () => {
    const limited = Object.assign(new Error('rate limit reached, slow down'), { status: 429 });
    expect(isPermanentQuota(limited)).toBe(false);
    expect(isOutage(limited)).toBe(true);
  });
});

describe('a long thread', () => {
  it('folds its oldest messages into one, keeping the newest and every tool result with its call', () => {
    const messages: ChatMessage[] = [{ role: 'system', content: 'contract' }];
    for (let i = 0; i < 450; i += 1) {
      messages.push({ role: 'assistant', content: `step ${i}`, toolCalls: [{ id: `c${i}`, name: 'read_file', input: { path: `f${i}.ts` } }] });
      messages.push({ role: 'tool', content: '', toolResults: [{ toolCallId: `c${i}`, content: `body ${i}` }] });
    }
    const loop = new CodeAgentLoop();
    loop.importThread(messages);
    (loop as unknown as { foldOldestMessages(): void }).foldOldestMessages();
    const thread = loop.exportThread();
    expect(thread[0]!.role).toBe('system');
    expect(thread[1]!.role).toBe('user');
    expect(thread[1]!.content).toContain('[You called read_file] {"path":"f0.ts"}');
    expect(thread[1]!.content).toContain('[Tool result] body 0');
    expect(thread.length).toBeLessThan(messages.length);
    // Every kept tool result still follows its call.
    const kept = thread.slice(2);
    expect(kept[0]!.role).toBe('assistant');
    expect(kept.every((message, index) => message.role !== 'tool' || kept[index - 1]?.toolCalls?.length)).toBe(true);
  });
});

it('still continues a conversation saved in the former folder, and forgets it there too', async () => {
  const before = process.env.CODE_SPACE_SESSION_THREAD_DIR;
  const cwd = process.cwd();
  const { mkdir, mkdtemp, writeFile, access } = await import('node:fs/promises');
  const old = await mkdtemp(`${stateDir}/former-`);
  const { loadSessionThread, clearSessionThread } = await import('../sessionThreadStore');
  try {
    delete process.env.CODE_SPACE_SESSION_THREAD_DIR;
    await mkdir(`${old}/.codoptic-cache/session-threads`, { recursive: true });
    const file = `${old}/.codoptic-cache/session-threads/former.json`;
    await writeFile(file, JSON.stringify({ sessionId: 'former', root: old, savedAt: Date.now(), messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] }));
    const spy = vi.spyOn(process, 'cwd').mockReturnValue(old);
    expect((await loadSessionThread('former', old))?.messages).toHaveLength(2);
    await clearSessionThread('former');
    await expect(access(file)).rejects.toThrow();
    spy.mockRestore();
  } finally {
    process.env.CODE_SPACE_SESSION_THREAD_DIR = before;
    expect(process.cwd()).toBe(cwd);
  }
});
