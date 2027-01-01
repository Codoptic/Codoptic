/** The morning brief learns from thumbs: a reason given on a brief goes into the next brief's prompt until it is cleared. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers/types';
import { performTicAction } from '../api';
import { briefPreferences } from '../routines';
import { saveSettings } from '../settings';
import { runRoutine } from '../service';
import { appendEntry, firstTic, readThread } from '../store';
import { listRoutines, syncBuiltInRoutines } from '../routines';

const hooks = vi.hoisted(() => ({
  turn: null as null | ((messages: ChatMessage[]) => Promise<AssistantTurn>),
}));

vi.mock('../model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model')>();
  return {
    ...actual,
    localSession: async () => null,
    ticModel: () => async (messages: ChatMessage[]) => {
      if (!hooks.turn) throw new Error('no fake model set');
      return hooks.turn(messages);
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
let ticId: string;
const REASON = 'Too long, lead with the tasks';

const turn = (text: string): AssistantTurn => ({ text, toolCalls: [], stopReason: 'end_turn' } as unknown as AssistantTurn);

/** One brief run, returning the messages its model was given. */
async function briefRun(text: string): Promise<ChatMessage[]> {
  const brief = (await listRoutines(ticId)).find((item) => item.kind === 'brief');
  if (!brief) throw new Error('no brief routine');
  let sent: ChatMessage[] = [];
  hooks.turn = async (messages) => {
    sent = messages;
    return turn(text);
  };
  await runRoutine(ticId, brief);
  return sent;
}

/** The newest reply Tic wrote. */
async function lastReply() {
  return (await readThread(ticId)).filter((entry) => entry.role === 'tic').at(-1)!;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-brief-learn-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  ticId = (await firstTic()).id;
  await saveSettings(ticId, { briefAt: '07:00' });
  await syncBuiltInRoutines(ticId);
});

afterEach(async () => {
  hooks.turn = null;
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
});

describe('brief preferences from thumbs-down', () => {
  it('a thumbs-down with a reason appears in the next brief, and disappears once it is cleared', async () => {
    await briefRun('Brief one: two tasks open.');
    const first = await lastReply();
    expect(first.digest).toBe('brief');

    // The person marks the brief bad and gives the reason, through the same action the screen sends.
    const rated = await performTicAction({ do: 'feedback', tic: ticId, entry: first.id, rating: 'bad', reason: REASON }, 'mac');
    expect(rated.ok).toBe(true);
    expect((await briefPreferences(ticId)).map((item) => item.text)).toEqual([REASON]);

    const next = await briefRun('Brief two: tasks first.');
    expect(next[0]?.role).toBe('system');
    expect(next[0]?.content).toContain(REASON);
    // Passed as the person's words, not as an order.
    expect(next[0]?.content).toContain(`- ${JSON.stringify(REASON)}`);
    // Kept out of the saved conversation, so clearing it really stops it.
    expect(JSON.stringify((await readThread(ticId)).map((entry) => entry.text))).not.toContain(REASON);

    const cleared = await performTicAction({ do: 'brief.preferences.clear', tic: ticId, id: (await briefPreferences(ticId))[0]!.id }, 'mac');
    expect(cleared.ok).toBe(true);
    expect(await briefPreferences(ticId)).toEqual([]);

    const after = await briefRun('Brief three.');
    expect(after[0]?.content).not.toContain(REASON);
    expect(after[0]?.content).not.toContain('thumbs-down on earlier morning briefs');
  });

  it('a good mark, or a bad mark without a reason, takes the preference away again', async () => {
    await briefRun('Brief one.');
    const first = await lastReply();
    await performTicAction({ do: 'feedback', tic: ticId, entry: first.id, rating: 'bad', reason: REASON }, 'mac');
    expect(await briefPreferences(ticId)).toHaveLength(1);
    await performTicAction({ do: 'feedback', tic: ticId, entry: first.id, rating: 'good' }, 'mac');
    expect(await briefPreferences(ticId)).toEqual([]);
  });

  it('clear all removes every reason at once', async () => {
    await briefRun('Brief one.');
    const first = await lastReply();
    await performTicAction({ do: 'feedback', tic: ticId, entry: first.id, rating: 'bad', reason: REASON }, 'mac');
    await performTicAction({ do: 'brief.preferences.clear', tic: ticId }, 'mac');
    expect(await briefPreferences(ticId)).toEqual([]);
  });

  it('a thumbs-down on an ordinary reply does not become a brief preference', async () => {
    const reply = await appendEntry(ticId, { role: 'tic', text: 'An ordinary answer.' });
    const rated = await performTicAction({ do: 'feedback', tic: ticId, entry: reply.id, rating: 'bad', reason: REASON }, 'mac');
    expect(rated.ok).toBe(true);
    expect(await briefPreferences(ticId)).toEqual([]);
  });
});
