/** A check-in reaches the person only through checkin_report: a model that just writes "nothing" bothers no one. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage, ToolSpec } from '@/lib/agent/providers/types';
import { visibleEntries } from '../conversations';
import { listRoutines, syncBuiltInRoutines } from '../routines';
import { runRoutine } from '../service';
import { saveSettings } from '../settings';
import { firstTic, readThread } from '../store';

const hooks = vi.hoisted(() => ({
  turns: [] as AssistantTurn[],
  asked: [] as string[],
  offered: [] as string[][],
  pushed: [] as string[],
}));

vi.mock('../model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model')>();
  return {
    ...actual,
    localSession: async () => null,
    ticModel: () => async (messages: ChatMessage[], tools: ToolSpec[]) => {
      hooks.offered.push(tools.map((tool) => tool.name));
      const last = messages.filter((message) => message.role === 'user').at(-1);
      hooks.asked.push(typeof last?.content === 'string' ? last.content : '');
      return hooks.turns.shift() ?? { text: 'Done.', toolCalls: [], stopReason: 'end_turn' };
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
vi.mock('@/lib/remote/push', () => ({
  pushToPhones: async (message: { body: string }) => {
    hooks.pushed.push(message.body);
    return 1;
  },
}));

const savedDir = process.env.CODOPTIC_STATE_DIR;
let dir: string;
let ticId: string;

const says = (text: string): AssistantTurn => ({ text, toolCalls: [], stopReason: 'end_turn' } as unknown as AssistantTurn);
const calls = (name: string, input: Record<string, unknown> = {}): AssistantTurn =>
  ({ text: '', toolCalls: [{ id: `c_${name}`, name, input }], stopReason: 'tool_use' } as unknown as AssistantTurn);

async function checkIn() {
  const routine = (await listRoutines(ticId)).find((item) => item.kind === 'checkin');
  if (!routine) throw new Error('no check-in routine');
  return runRoutine(ticId, routine);
}
const chat = async () => visibleEntries(await readThread(ticId)).map((entry) => entry.text);

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-checkin-delivery-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  ticId = (await firstTic()).id;
  await saveSettings(ticId, { checkin: { everyMinutes: 60, from: '00:00', to: '23:59' }, quiet: null });
  await syncBuiltInRoutines(ticId);
  hooks.turns = [];
  hooks.asked = [];
  hooks.offered = [];
  hooks.pushed = [];
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
});

describe('how a check-in reaches the person', () => {
  it('sends and shows only the message it reported', async () => {
    hooks.turns = [calls('checkin_report', { message: 'The invoice is due today.' }), says('Reported it.')];
    expect(await checkIn()).toEqual({ outcome: 'ran' });
    expect(hooks.pushed).toEqual(['The invoice is due today.']);
    expect(await chat()).toEqual(['The invoice is due today.']);
    expect(hooks.offered[0]).toContain('checkin_report');
    expect(hooks.offered[0]).not.toContain('tell_person');
  });

  it('sends and shows nothing when there is nothing to report', async () => {
    hooks.turns = [calls('nothing_to_report'), says('Nothing needs your attention right now.')];
    expect(await checkIn()).toEqual({ outcome: 'nothing' });
    expect(hooks.pushed).toEqual([]);
    expect(await chat()).toEqual([]);
  });

  it('asks once more when neither tool was used, and then takes the answer', async () => {
    hooks.turns = [says('Nothing needs your attention right now.'), calls('nothing_to_report'), says('Done.')];
    expect(await checkIn()).toEqual({ outcome: 'nothing' });
    expect(hooks.asked[1]).toContain('Nothing was sent.');
    expect(hooks.pushed).toEqual([]);
    expect(await chat()).toEqual([]);
  });

  it('keeps the words in the chat, and pushes nothing, when the model never uses a tool', async () => {
    hooks.turns = [says('The report is late.'), says('As I said, the report is late.')];
    expect(await checkIn()).toEqual({ outcome: 'nothing' });
    expect(hooks.pushed).toEqual([]);
    expect(await chat()).toEqual(['The report is late.']);
  });
});
