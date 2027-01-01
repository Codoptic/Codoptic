import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { RUN_MESSAGE_HEADING } from '@/lib/code-space/clarificationAnswers';
import { AgentRuntime } from '../agentRuntime';
import { claimFiles, releaseFiles } from '../fileClaims';
import { listRunRecords } from '../runIndex';
import { isRunLive, sendRunMessage } from '../runMessages';
import { scheduledRunRequest } from '../schedules/scheduler';
import { listAllSchedules } from '../schedules/store';
import type { CodeAgentContext } from '../tools/context';
import type { ToolHost } from '../tools/host';
import { listRunsTool, manageScheduleTool, messageRunTool, readRunTool, startRunTool } from '../tools/runsTools';
import { waitFor } from '../tools/waitTool';

vi.mock('@/lib/agent/providers', async (original) => {
  const chatTurnWithTools = vi.fn();
  return { ...(await original<object>()), chatTurnWithTools, chatTurnWithToolsStream: async function* (...args: unknown[]) { yield { type: 'final', turn: await chatTurnWithTools(...args) }; } };
});
vi.mock('../fullAccess', async (original) => ({ ...(await original<object>()), neverAsks: () => full }));
let full = true;
const mocked = vi.mocked(chatTurnWithTools);
const turn = (name: string, input: Record<string, unknown>): AssistantTurn => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: `${name}-${Math.random()}`, name, input }] });
const finish = (summary: string) => turn('attempt_completion', { success: true, completedOriginalRequest: true, summary });

let dir: string;
let root: string;
const NAMES = ['CODE_SPACE_SESSION_THREAD_DIR', 'CODOPTIC_STATE_DIR', 'OPENAI_API_KEY', 'CODE_SPACE_PROVIDER'] as const;
const saved = NAMES.map((name) => process.env[name]);
const seen: ChatMessage[][] = [];
beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-runs-'));
  root = path.join(dir, 'alpha');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# p\n');
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.OPENAI_API_KEY = 'sk-test-not-real';
  full = true;
  seen.length = 0;
  mocked.mockReset().mockImplementation(async (...args: unknown[]) => (seen.push(JSON.parse(JSON.stringify(args[1]))), finish('The port is 4100.')));
});
afterEach(async () => {
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});
const run = (sessionId: string, content: string, mode: 'code' | 'ask' = 'code') => new AgentRuntime().run({ sessionId, projectRoot: root, projectName: 'alpha', messages: [{ role: 'user', content }], mode, model: 'test', providerId: 'openai', openTabs: [], toolBudget: 10, autonomy: 'full_access_local', attachments: [] } as never, () => undefined);
/** No run is working any more: one still going would answer from the next test's script. */
const quiet = () => vi.waitFor(async () => {
  const runs = await listRunRecords(isRunLive);
  expect(runs.some((item) => isRunLive(item.runId))).toBe(false);
  expect(runs.every((item) => item.endedAt)).toBe(true);
}, { timeout: 15_000 });
const ctx = (extra: Partial<CodeAgentContext> = {}) => ({ root, runId: 'run:me', sessionId: 's-me', projectId: 'alpha', autonomy: 'full_access_local', ...extra }) as CodeAgentContext;
const call = (input: Record<string, unknown>) => ({ id: '1', name: 'x', input });
const host = (parked: unknown = null) => ({ parkApproval: vi.fn(async () => parked) }) as unknown as ToolHost & { parkApproval: ReturnType<typeof vi.fn> };

describe('seeing and reading other runs', () => {
  it('lists each other conversation once and reads what it reported', async () => {
    await run('s-a', 'Find the port');
    const listed = await listRunsTool(call({}), ctx());
    expect(listed.content).toMatch(/alpha \| finished .*Find the port/);
    const id = (await listRunRecords(() => false))[0]!.runId;
    const read = await readRunTool(call({ runId: id }));
    expect(read.content).toContain('Find the port');
    expect(read.content).toMatch(/<report>[\s\S]*4100/);
    expect((await listRunsTool(call({}), ctx({ sessionId: 's-a' }))).content).toMatch(/no other runs/);
    expect((await waitFor(call({ reason: 'x', runId: id }), ctx())).content).toMatch(/already ended/);
  }, 60_000);
});

describe('messages between runs', () => {
  it('starts an ended conversation again with the words, marked as not from the person', async () => {
    await run('s-a', 'Find the port');
    const id = (await listRunRecords(() => false))[0]!.runId;
    seen.length = 0;
    const sent = await messageRunTool(call({ runId: id, text: 'The port moved to 4200. Please check.' }), ctx());
    expect(sent.isError, sent.content).toBeFalsy();
    await vi.waitFor(() => expect(JSON.stringify(seen)).toContain('The port moved to 4200'), { timeout: 10_000 });
    const said = JSON.stringify(seen);
    expect(said).toContain(RUN_MESSAGE_HEADING);
    expect(said).toContain('not from the person');
    expect(said).toContain('Find the port');
    await vi.waitFor(async () => expect((await listRunRecords(() => false)).every((item) => item.endedAt)).toBe(true), { timeout: 10_000 });
    // The same words again, and too many of them, are not sent.
    expect((await messageRunTool(call({ runId: id, text: 'The port moved to 4200. Please check.' }), ctx())).content).toMatch(/already sent/);
    expect((await sendRunMessage({ runId: 'run:me', sessionId: 's-a' }, id, 'hello')).ok).toBe(false);
  }, 40_000);

  it('does not count the messages between two conversations, so no hourly limit cuts them off (owner decision, F6)', async () => {
    await run('s-b', 'Wait here');
    const id = (await listRunRecords(() => false))[0]!.runId;
    const results = [];
    for (let i = 0; i <= 16; i += 1) {
      results.push(await sendRunMessage({ runId: 'run:me', sessionId: 's-loop' }, id, `ping ${i}`));
    }
    expect(results.filter((item) => item.ok)).toHaveLength(17);
    // The same words again are still dropped: that is what keeps two runs from keeping each other busy.
    expect((await sendRunMessage({ runId: 'run:me', sessionId: 's-loop' }, id, 'ping 1')).said).toMatch(/already sent/);
    await quiet();
  }, 60_000);
});

describe('list_runs: who works on what in the project', () => {
  it('shows the helpers still working and the files they hold, in this project only', async () => {
    const claimed = await claimFiles(root, 'run:other/h3', 'helper h3 (implementer) of run run:other', ['src/a.ts']);
    expect(claimed).toBe(true);
    const helpers = {
      views: () => [{ id: 'h1', role: 'explorer', task: 'Look at the build', state: 'running', reported: false, files: undefined }],
    } as unknown as CodeAgentContext['helpers'];
    const text = (await listRunsTool(call({}), ctx({ helpers }))).content;
    expect(text).toContain('Working in this project now:');
    expect(text).toContain('- helper h1 (explorer) of run run:me: Look at the build');
    expect(text).toContain('src/a.ts is held by helper h3 (implementer) of run run:other');
    releaseFiles(root, 'run:other/h3');
    const after = (await listRunsTool(call({}), ctx({ helpers }))).content;
    expect(after).not.toContain('src/a.ts');
  });
});

describe('start_run', () => {
  it('works in its own copy on a branch, and what it leaves is committed there', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    await new Promise((resolve) => setTimeout(resolve, 200));
    const turns = [turn('create_files', { files: [{ path: 'side.txt', content: 'side\n', reason: 'x' }] })];
    // Only this run takes from the script: a conversation of the test before, still answering, used to take the one turn that writes.
    mocked.mockImplementation(async (...args: unknown[]) => (JSON.stringify(args[1]).includes('Write side.txt') ? turns.shift() : undefined) ?? finish('Wrote side.txt.'));
    vi.stubEnv('FREE_ROUTER_API_KEY', 'fr-test-not-real');
    const started = await startRunTool(host(), call({ task: 'Write side.txt' }), ctx());
    expect(started.isError, started.content).toBeFalsy();
    const branch = /branch (codoptic\/run-\w+)/.exec(started.content)![1]!;
    await vi.waitFor(() => expect(git('show', '--name-only', '--format=%s', branch)).toContain('side.txt'), { timeout: 30_000 });
    expect(existsSync(path.join(root, 'side.txt'))).toBe(false);
    expect((await listRunRecords(() => false)).find((item) => item.startedBy === 's-me')).toBeTruthy();
    vi.unstubAllEnvs();
  }, 40_000);

  it('asks first without Full Access, and a refusal starts nothing', async () => {
    full = false;
    const asking = host({ content: 'Declined.', isError: true });
    expect((await startRunTool(asking, call({ prompt: 'x' }), ctx())).content).toBe('Declined.');
    expect(asking.parkApproval).toHaveBeenCalledTimes(1);
    expect((await manageScheduleTool(asking, call({ action: 'create', prompt: 'x', timing: { kind: 'daily', time: '09:00' } }), ctx())).content).toBe('Declined.');
    expect(await listAllSchedules()).toHaveLength(0);
    expect(await listRunRecords(() => false)).toHaveLength(0);
  });

  it('refuses an unknown project', async () => {
    expect((await startRunTool(host(), call({ prompt: 'x', project: '/etc' }), ctx())).content).toMatch(/No project/);
  });
});

describe('manage_schedule', () => {
  it('makes, lists and deletes one, and says what is wrong with a bad one', async () => {
    const made = await manageScheduleTool(host(), call({ action: 'create', name: 'Morning check', prompt: 'Check the tests', timing: { kind: 'daily', time: '09:00' } }), ctx());
    expect(made.content).toMatch(/Scheduled "Morning check"/);
    const [record] = await listAllSchedules();
    expect((await manageScheduleTool(host(), call({ action: 'list' }), ctx())).content).toContain(record!.id);
    expect((await manageScheduleTool(host(), call({ action: 'create', prompt: 'x', timing: { kind: 'every', minutes: 1 } }), ctx())).isError).toBe(true);
    expect(scheduledRunRequest(record!, Date.now(), { state: 'done', answer: 'Two tests fail.', startedAt: 0 }).messages[0]!.content).toMatch(/Check the tests[\s\S]*Two tests fail/);
    await manageScheduleTool(host(), call({ action: 'delete', id: record!.id }), ctx());
    expect(await listAllSchedules()).toHaveLength(0);
  });
});
