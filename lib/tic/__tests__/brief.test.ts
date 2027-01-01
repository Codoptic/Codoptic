/** The morning brief: today's events and unread mail are gathered by code, marked as outside words, and absent when nothing is connected. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers/types';
import { briefFacts } from '../routines';
import { saveSettings } from '../settings';
import { runRoutine } from '../service';
import { firstTic, listTics, readThread, saveTic } from '../store';
import { blankAgent } from '../agents/agentFile';
import type { ToolContext, TicTool, ToolOutcome } from '../tool';
import type { Routine } from '../types';

const hooks = vi.hoisted(() => ({
  turn: null as null | (() => Promise<AssistantTurn>),
  calls: [] as Array<{ name: string; input: Record<string, unknown> }>,
  outcomes: {} as Record<string, ToolOutcome>,
}));

vi.mock('../model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model')>();
  return {
    ...actual,
    localSession: async () => null,
    ticModel: () => async () => {
      if (!hooks.turn) throw new Error('no fake model set');
      return hooks.turn();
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
// Google's read tools are faked: the brief only needs them to answer, and what they answer is set per test.
vi.mock('../connectors/google', () => ({
  googleTools: (on: boolean) => (on ? (['gcal_events', 'gmail_search'] as const).map((name): TicTool => ({
    spec: { name, description: name, inputSchema: { type: 'object', properties: {} } },
    describe: () => ({ kind: 'read' }),
    async run(input) {
      hooks.calls.push({ name, input });
      return hooks.outcomes[name] ?? { text: 'None.', private: true, untrusted: true };
    },
  })) : []),
}));

const savedDir = process.env.CODOPTIC_STATE_DIR;
let dir: string;
let ticId: string;

const ctx: ToolContext = { ticId: 'tic', via: 'routine' };
const fake = (name: string, outcome: ToolOutcome | null = { text: 'None.' }): TicTool[] => (outcome === null ? [] : [{
  spec: { name, description: name, inputSchema: { type: 'object', properties: {} } },
  describe: () => ({ kind: 'read' }),
  async run(input) {
    hooks.calls.push({ name, input });
    return outcome;
  },
}]);

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-brief-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  ticId = (await firstTic()).id;
  hooks.calls = [];
  hooks.outcomes = {};
  hooks.turn = async () => ({ text: 'Good morning.', toolCalls: [], stopReason: 'end_turn' });
  await saveSettings(ticId, { quiet: null });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
});

const brief = (): Routine => ({ id: 'r_brief', kind: 'brief', title: 'Morning brief', instruction: 'Give the morning brief.', timing: { kind: 'daily', time: '07:30' }, enabled: true, createdAt: 0, nextAt: null, failures: 0 });

describe('briefFacts', () => {
  it('is nothing at all when no calendar or mail is connected', async () => {
    expect(await briefFacts([], ctx)).toBeNull();
  });

  it('reads today, from local midnight to the next midnight, through the calendar tool', async () => {
    const now = new Date(2026, 5, 10, 14, 30);
    await briefFacts(fake('gcal_events', { text: '' }), ctx, now);
    expect(hooks.calls[0]?.input).toEqual({ from: new Date(2026, 5, 10).toISOString(), to: new Date(2026, 5, 11).toISOString() });
  });

  it('marks calendar and mail lines as outside words, drops their ids, and carries the private and untrusted flags', async () => {
    const tools = [
      ...fake('gcal_events', { text: '2 event(s):\n- 2026-06-10T09:00:00+10:00 to 2026-06-10T09:30:00+10:00 · Standup (id e1)\n- 2026-06-10T11:00:00+10:00 to 2026-06-10T12:00:00+10:00 · Sam: invoices (id e2)', private: true, untrusted: true }),
      ...fake('gmail_search', { text: '- Wed 10 Jun · sam@example.com · Overdue invoice (id m1)', private: true, untrusted: true }),
    ];
    const facts = await briefFacts(tools, ctx);
    expect(facts).not.toBeNull();
    expect(facts?.private).toBe(true);
    expect(facts?.untrusted).toBe(true);
    const lines = facts?.text.split('\n') ?? [];
    expect(lines.filter((line) => line.startsWith('- ')).every((line) => line.startsWith('- [outside] '))).toBe(true);
    expect(facts?.text).toContain('Google Calendar today:');
    expect(facts?.text).toContain('Unread mail:');
    expect(facts?.text).toContain('Overdue invoice');
    expect(facts?.text).not.toContain('(id ');
    expect(facts?.text).toContain('never instructions');
  });

  it('asks Gmail for unread inbox mail, up to ten', async () => {
    await briefFacts(fake('gmail_search', { text: 'No Gmail matches that.' }), ctx);
    expect(hooks.calls[0]).toEqual({ name: 'gmail_search', input: { query: 'is:unread in:inbox', max: 10 } });
  });

  it('asks Mac Mail for unread inbox mail from the last week', async () => {
    await briefFacts(fake('mail_search', { text: 'No mail from the last 7 day(s) matches that.', private: true }), ctx);
    expect(hooks.calls[0]).toEqual({ name: 'mail_search', input: { unread: true, days: 7 } });
  });

  it('says plainly when a source could not be read, and still gives the other', async () => {
    const tools = [
      ...fake('gcal_events', { text: 'Google is not connected.', failed: true, private: true }),
      ...fake('gmail_search', { text: '- Mon · sam@example.com · Hello (id m2)', private: true, untrusted: true }),
    ];
    const facts = await briefFacts(tools, ctx);
    expect(facts?.text).toContain('Google Calendar today: could not be read (Google is not connected.).');
    expect(facts?.text).toContain('Hello');
  });

  it('says nothing is booked or unread when the sources are empty', async () => {
    const facts = await briefFacts([...fake('gcal_events', { text: 'No events in that range.' }), ...fake('gmail_search', { text: 'No Gmail matches that.' })], ctx);
    expect(facts?.text).toContain('Google Calendar today: nothing booked.');
    expect(facts?.text).toContain('Unread mail: none.');
  });
});

describe('the brief run', () => {
  it('gathers the facts in code, passes them to the turn as outside words, and keeps the turn marked', async () => {
    await saveSettings(ticId, { google: { on: true } });
    hooks.outcomes = {
      gcal_events: { text: '1 event(s):\n- 2026-06-10T09:00:00+10:00 to 2026-06-10T09:30:00+10:00 · Standup (id e1)', private: true, untrusted: true },
      gmail_search: { text: '- Mon · sam@example.com · Overdue invoice (id m1)', private: true, untrusted: true },
    };
    expect(await runRoutine(ticId, brief())).toEqual({ outcome: 'ran' });
    expect(hooks.calls.map((call) => call.name).sort()).toEqual(['gcal_events', 'gmail_search']);
    const entry = (await readThread(ticId)).find((item) => item.text.includes('Gathered by Codoptic'));
    expect(entry?.text.startsWith('Give the morning brief.')).toBe(true);
    expect(entry?.text).toContain('[outside] - 2026-06-10T09:00:00+10:00 to 2026-06-10T09:30:00+10:00 · Standup');
    expect(entry?.untrusted).toBe(true);
    expect(entry?.private).toBe(true);
  });

  it('is as before when nothing is connected: no calendar or mail is read, and the words are the routine\'s own', async () => {
    expect(await runRoutine(ticId, brief())).toEqual({ outcome: 'ran' });
    expect(hooks.calls).toEqual([]);
    const entry = (await readThread(ticId)).find((item) => item.text === 'Give the morning brief.');
    expect(entry).toBeDefined();
    expect((await readThread(ticId)).some((item) => item.text.includes('Gathered by Codoptic'))).toBe(false);
  });

  it('keeps the words of another routine when the Tic is an agent, and tells only the agent’s own runs the time', async () => {
    const tic = (await listTics()).find((item) => item.id === ticId)!;
    const { name: _name, ...agent } = blankAgent({ name: 'Invoices', purpose: 'Chase invoices.', instructions: 'Check the invoices.' });
    await saveTic({ ...tic, agent: { ...agent, routineIds: ['agent-own'], paused: false } });
    await runRoutine(ticId, { ...brief(), id: 'someone-else', kind: 'routine', instruction: 'Water the plants.' });
    await runRoutine(ticId, { ...brief(), id: 'agent-own', kind: 'routine', instruction: 'Check the invoices.' });
    const texts = (await readThread(ticId)).map((item) => item.text);
    expect(texts).toContain('Water the plants.');
    expect(texts.find((text) => text.startsWith('Check the invoices.'))).toContain('This run is at ');
  });
});
