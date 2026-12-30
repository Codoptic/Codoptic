import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';
import { getBackgroundJob, recordJobProcess, resetBackgroundJobs, restoreBackgroundJobs, startBackgroundJob } from '../backgroundJobs';
import { CoalescedSave } from '../coalescedSave';
import { PermissionManager } from '../permissionManager';
import { loadSessionThread } from '../sessionThreadStore';
import { SubagentRunner } from '../subagentRunner';
import { TerminalRunner } from '../terminalRunner';
import { longWriteText } from '../tools/editTools';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

// Platform audit, 2026-12-23: what a run leaves behind when it, a helper or the server stops part-way.

// The model's replies here are a fixed list, with none for the question whether the person asked for a change. They did.
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => true, answered: async () => false }) }));

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const until = async (check: () => unknown, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

let dir: string;
const saved = { threads: process.env.CODE_SPACE_SESSION_THREAD_DIR, state: process.env.CODOPTIC_STATE_DIR };

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-reliability-'));
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  mockedTurn.mockReset();
  resetBackgroundJobs();
});

afterEach(async () => {
  for (const [name, value] of [['CODE_SPACE_SESSION_THREAD_DIR', saved.threads], ['CODOPTIC_STATE_DIR', saved.state]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  resetBackgroundJobs();
  await rm(dir, { recursive: true, force: true });
});

describe('a run whose server dies part-way', () => {
  it('has already saved the message, the work so far and the changed files', async () => {
    const root = path.join(dir, 'project');
    await mkdir(root);
    await writeFile(path.join(root, 'package.json'), '{}');
    const stop = new AbortController();
    mockedTurn.mockResolvedValueOnce(turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'a.txt', content: 'hello\n', reason: 'x' }] } }] }));
    // The second answer never comes, which is where the server "dies": what is on disk now is all that survives.
    mockedTurn.mockImplementation(() => new Promise(() => {}));
    const done = new AgentRuntime().run(
      {
        sessionId: 's-crash', projectRoot: root, projectName: 'p', messages: [{ role: 'user', content: 'Write a.txt with hello.' }],
        mode: 'code', model: 'test', providerId: 'openai', apiKey: 'sk-test-not-real', openTabs: [], autonomy: 'full_access_local', attachments: [],
      },
      () => undefined,
      stop.signal,
    );
    try {
      await until(async () => (await loadSessionThread('s-crash', root))?.pendingChanges?.length);
      const thread = (await loadSessionThread('s-crash', root))!;
      expect(JSON.stringify(thread.messages)).toContain('Write a.txt with hello.');
      expect(thread.messages.at(-1)?.toolResults?.[0]?.toolCallId).toBe('c1');
      expect(thread.pendingChanges).toEqual([{ path: 'a.txt', beforeContent: '', existedBefore: false }]);
      expect(thread.turns).toBe(1);
    } finally {
      stop.abort();
      await done.catch(() => undefined);
    }
  }, 20_000);
});

describe('coalesced saves', () => {
  it('never overlap, and the last one sees the latest state', async () => {
    let state = 0;
    let active = 0;
    const seen: number[] = [];
    const saver = new CoalescedSave(async () => {
      expect(++active).toBe(1);
      const now = state;
      await new Promise((resolve) => setTimeout(resolve, 10));
      seen.push(now);
      active -= 1;
    });
    for (state = 1; state <= 5; state += 1) saver.request();
    state = 5;
    await saver.settled();
    expect(seen).toHaveLength(2);
    expect(seen.at(-1)).toBe(5);
  });
});

describe('a helper with its own stop signal', () => {
  it('stops when that signal fires, though the run goes on', async () => {
    const parent = {
      root: dir, runId: 'r', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: () => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(),
      checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), signal: new AbortController().signal,
    } as unknown as CodeAgentContext;
    mockedTurn.mockImplementation(() => new Promise(() => {}));
    const stop = new AbortController();
    const helper = new SubagentRunner(parent, { id: 'openai', model: 'm', apiKey: 'k' } as never, 'p').spawn({ role: 'explorer', task: 'look', signal: stop.signal });
    await until(() => mockedTurn.mock.calls.length);
    stop.abort();
    const result = await Promise.race([helper.catch(() => ({ success: false })), new Promise<string>((resolve) => setTimeout(() => resolve('still running'), 3000))]);
    expect(result).toMatchObject({ success: false });
  });
});

describe.skipIf(process.platform === 'win32')('a background job whose server died', () => {
  const jobsPath = () => path.join(dir, 'state', 'jobs', 'background.json');
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  async function leftover(change: (record: Record<string, unknown>) => void) {
    const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    const job = startBackgroundJob('sleep 30');
    recordJobProcess(job.jobId, child.pid!);
    await until(() => getBackgroundJob(job.jobId)?.pidStarted);
    resetBackgroundJobs();
    const records = JSON.parse(await readFile(jobsPath(), 'utf8')) as Record<string, unknown>[];
    change(records[0]!);
    await writeFile(jobsPath(), JSON.stringify(records));
    restoreBackgroundJobs();
    return { child, exited, jobId: job.jobId };
  }

  it('is stopped by the next server', async () => {
    const { exited, jobId } = await leftover((record) => { record.serverPid = 2 ** 30; });
    await exited;
    expect(getBackgroundJob(jobId)?.output).toMatch(/Its process was stopped/);
  });

  it('is left alone when the process id now belongs to another program', async () => {
    const { child, jobId } = await leftover((record) => { record.serverPid = 2 ** 30; record.pidStarted = 'Mon Jan  1 00:00:00 2001'; });
    expect(getBackgroundJob(jobId)?.lost).toBe(true);
    expect(alive(child.pid!)).toBe(true);
    child.kill('SIGKILL');
  });

  it('is left alone, and kept on record, while the server that started it is running', async () => {
    // A record names its server by pid and start time, so both are that running program's.
    const started = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.ppid)], { env: { ...process.env, LC_ALL: 'C' } }).toString().trim();
    const { child, jobId } = await leftover((record) => { record.serverPid = process.ppid; record.serverStarted = started; });
    expect(getBackgroundJob(jobId)).toBeUndefined();
    expect(alive(child.pid!)).toBe(true);
    startBackgroundJob('another');
    expect(await readFile(jobsPath(), 'utf8')).toContain(jobId);
    child.kill('SIGKILL');
  });
});

describe('a file written as plain replies', () => {
  it('leaves out what the model says above the opening line', () => {
    expect(longWriteText('Here is the module:\n@@FILE_TEXT@@\nexport const a = 1;\n')).toBe('export const a = 1;\n');
  });
  it('keeps the whole reply when there is no opening line', () => {
    expect(longWriteText('export const a = "@@FILE_TEXT@@";\n')).toBe('export const a = "@@FILE_TEXT@@";\n');
  });
});
