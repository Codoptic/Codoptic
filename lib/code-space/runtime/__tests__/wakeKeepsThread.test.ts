import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime } from '../agentRuntime';
import { wakeNow, cancelWake } from '../wakes/dispatcher';
import { listWakes, loadWake } from '../wakes/store';
import { listRunRecords } from '../runIndex';

// The model's replies here are a fixed list, with none for the question whether the person asked for a change. They did.
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => true, answered: async () => false }) }));

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return { chatTurnWithTools, chatTurnWithToolsStream: async function* (...args: unknown[]) { yield { type: 'final', turn: await chatTurnWithTools(...args) }; } };
});
const mocked = vi.mocked(chatTurnWithTools);

let dir: string;
let root: string;
const NAMES = ['CODE_SPACE_SESSION_THREAD_DIR', 'CODOPTIC_STATE_DIR', 'OPENAI_API_KEY'] as const;
const saved = NAMES.map((name) => process.env[name]);

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-wakethread-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# p\n');
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.OPENAI_API_KEY = 'sk-test-not-real';
  mocked.mockReset();
});
afterEach(async () => {
  for (const wake of await listWakes()) await cancelWake(wake.sessionId);
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const turn = (name: string, input: Record<string, unknown>): AssistantTurn => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: `${name}-${Math.random()}`, name, input }] });
const done = (summary: string) => turn('attempt_completion', { success: true, completedOriginalRequest: true, summary });
const sleepFor = (reason: string) => turn('wait_for', { reason, minutes: 600 });

describe('a conversation that wakes more than once', () => {
  it('keeps its thread on the second and later wakes, so the model still sees what it did in the first run', async () => {
    const queue: AssistantTurn[] = [
      turn('create_files', { files: [{ path: 'zz-first.txt', content: 'first\n', reason: 'x' }] }),
      sleepFor('the import, then the second file'),
      turn('create_files', { files: [{ path: 'zz-second.txt', content: 'second\n', reason: 'x' }] }),
      sleepFor('the export, then finish'),
    ];
    const seen: ChatMessage[][] = [];
    mocked.mockImplementation(async (...args: unknown[]) => {
      seen.push(JSON.parse(JSON.stringify(args[1])));
      return queue.shift() ?? done('Both are written.');
    });
    const run = (sessionId: string, text: string) => new AgentRuntime().run({
      sessionId, projectRoot: root, projectName: 'p', messages: [{ role: 'user', content: text }], mode: 'code', model: 'test', providerId: 'openai',
      openTabs: [], toolBudget: 10, autonomy: 'full_access_local', attachments: [],
    } as never, (_event: AgentSSEEvent) => undefined);
    await run('s-thread', 'Make the first file, wait, then carry on');
    expect(await wakeNow('s-thread')).toBe(true);
    await vi.waitFor(async () => expect(await readdir(root)).toContain('zz-second.txt'), { timeout: 15_000 });
    // The second run has ended asleep (its wait is on record) before the next wake is sent: a wake sent to a run still ending would be steered into it.
    await vi.waitFor(async () => expect((await listRunRecords(() => false)).filter((run) => run.sessionId === 's-thread' && run.state === 'asleep')).toHaveLength(2), { timeout: 15_000 });
    expect(await loadWake('s-thread')).not.toBeNull();
    expect(await wakeNow('s-thread')).toBe(true);
    await vi.waitFor(() => expect(seen).toHaveLength(5), { timeout: 15_000 });
    // Its tool results and its own replies from the first run are in the conversation it starts with.
    expect(seen.at(-1)!.filter((message) => message.role === 'tool').length).toBeGreaterThan(0);
  }, 60_000);
});
