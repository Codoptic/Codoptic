import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { WAKE_HEADING, askedFor } from '@/lib/code-space/clarificationAnswers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime } from '../agentRuntime';
import { cancelWake } from '../wakes/dispatcher';
import { listWakes, loadWake } from '../wakes/store';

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
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-waits-'));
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



describe('a person writes while a wait is pending', () => {
  const turn = (name: string, input: Record<string, unknown>): AssistantTurn => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: `${name}-${Math.random()}`, name, input }] });
  const done = (summary: string) => turn('attempt_completion', { success: true, completedOriginalRequest: true, summary });
  const runWith = (sessionId: string, text: string) => new AgentRuntime().run({
    sessionId, projectRoot: root, projectName: 'p', messages: [{ role: 'user', content: text }], mode: 'code', model: 'test', providerId: 'openai',
    openTabs: [], toolBudget: 10, autonomy: 'full_access_local', attachments: [],
  } as never, () => undefined);

  it('calls the old wait off: it does not wake the conversation later', async () => {
    const queue: AssistantTurn[] = [turn('create_files', { files: [{ path: 'a.txt', content: 'a\n', reason: 'x' }] }), turn('wait_for', { reason: 'the import to finish, then I write b.txt', minutes: 600 })];
    mocked.mockImplementation(async () => queue.shift() ?? done('It is on track.'));
    await runWith('s-asked', 'Write a.txt, wait for the import, then write b.txt');
    expect(await loadWake('s-asked')).not.toBeNull();
    await runWith('s-asked', 'How is it going?');
    expect(await loadWake('s-asked')).toBeNull();
  }, 30_000);
});
