/** The research digest: a read-only run, given only the read tools and the typed topics, with nothing written while it runs. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers/types';
import { readAudit } from '../audit';
import { saveSettings } from '../settings';
import { runRoutine, changeSettings } from '../service';
import { appendEntry, firstTic, readState, readThread, updateState } from '../store';
import { createResearchKit } from '../tools/research';
import { listRoutines, syncBuiltInRoutines } from '../routines';

const hooks = vi.hoisted(() => ({
  turn: null as null | ((messages: ChatMessage[], tools: string[]) => Promise<AssistantTurn>),
}));

vi.mock('../model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model')>();
  return {
    ...actual,
    localSession: async () => null,
    ticModel: () => async (messages: ChatMessage[], tools: Array<{ name: string }>) => {
      if (!hooks.turn) throw new Error('no fake model set');
      return hooks.turn(messages, tools.map((tool) => tool.name));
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
vi.mock('@/lib/search/webSearch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/search/webSearch')>();
  return {
    ...actual,
    searchWeb: async () => ({ results: [{ url: 'https://example.com/a', title: 'Council plan', highlights: ['A new plan was approved.'] }] }),
  };
});
vi.mock('@/lib/research/pageReader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/research/pageReader')>();
  return {
    ...actual,
    readPlainPage: async (url: string) => ({ title: 'Council plan', text: `Page text for ${url}. The plan was approved.` }),
  };
});

const savedDir = process.env.CODOPTIC_STATE_DIR;
let dir: string;
let ticId: string;

const turn = (text: string, toolCalls: AssistantTurn['toolCalls'] = []): AssistantTurn => ({ text, toolCalls, stopReason: 'end_turn' } as unknown as AssistantTurn);

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-research-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  ticId = (await firstTic()).id;
});

afterEach(async () => {
  hooks.turn = null;
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
});

/** Turns research on with the given topics and returns its routine record. */
async function turnOnResearch(topics: string[]) {
  await saveSettings(ticId, { research: { topics, at: '07:00' } });
  await syncBuiltInRoutines(ticId);
  const record = (await listRoutines(ticId)).find((item) => item.kind === 'research');
  if (!record) throw new Error('no research routine');
  return record;
}

describe('research tool list', () => {
  it('every tool the research run is given is a read, and the run offers only those', async () => {
    const kit = createResearchKit({ search: async () => [], fetchPage: async () => ({ title: null, text: '' }) });
    expect(kit.tools.map((tool) => tool.spec.name)).toEqual(['research_search', 'research_read']);
    for (const tool of kit.tools) {
      expect(tool.describe({ query: 'x', url: 'https://example.com' }).kind).toBe('read');
    }
  });

  it('the model is offered only the read tools, on every step of the run', async () => {
    await turnOnResearch(['council planning']);
    const offered: string[][] = [];
    let step = 0;
    hooks.turn = async (_messages, tools) => {
      offered.push(tools);
      step += 1;
      if (step === 1) return turn('', [{ id: 'c1', name: 'research_search', input: { query: 'council planning' } }]);
      return turn('- A plan was approved. Source: https://example.com/a');
    };
    const record = (await listRoutines(ticId)).find((item) => item.kind === 'research')!;
    await runRoutine(ticId, record);
    expect(offered.length).toBeGreaterThan(1);
    for (const names of offered) expect(names).toEqual(['research_search', 'research_read']);
  });
});

describe('research run', () => {
  it('refuses a write tool the model asks for, writes no audit row, and changes no state', async () => {
    const record = await turnOnResearch(['council planning']);
    const before = await readState(ticId);
    let step = 0;
    const seenResults: string[] = [];
    hooks.turn = async (messages) => {
      step += 1;
      const last = messages.at(-1);
      if (last?.role === 'tool') seenResults.push(...(last.toolResults ?? []).map((result) => result.content));
      if (step === 1) return turn('', [
        { id: 'c1', name: 'research_search', input: { query: 'council planning' } },
        { id: 'c2', name: 'gmail_send', input: { to: 'someone@example.com', body: 'hello' } },
        { id: 'c3', name: 'calendar_delete', input: { id: 'evt_1' } },
      ]);
      if (step === 2) return turn('', [{ id: 'c4', name: 'research_read', input: { url: 'https://example.com/a' } }]);
      return turn('- A plan was approved. Source: https://example.com/a');
    };
    await runRoutine(ticId, record);
    expect(seenResults.join('\n')).toContain('There is no read tool called gmail_send in this run.');
    expect(seenResults.join('\n')).toContain('There is no read tool called calendar_delete in this run.');
    expect(await readAudit(ticId, 100)).toEqual([]);
    expect(await readState(ticId)).toEqual(before);
  });

  it('sends the model only the typed topics: no memory, mail or earlier words', async () => {
    const record = await turnOnResearch(['council planning']);
    await updateState(ticId, (state) => {
      state.memory.push({ id: 'm_private', text: 'Private memory SECRET-7731', at: Date.now(), origin: 'you', private: true });
    });
    await appendEntry(ticId, { role: 'you', text: 'My mail says MAIL-SECRET-4420', via: 'mac', private: true });
    const sent: ChatMessage[][] = [];
    let step = 0;
    hooks.turn = async (messages) => {
      sent.push(messages);
      step += 1;
      if (step === 1) return turn('', [{ id: 'c1', name: 'research_search', input: { query: 'council planning' } }]);
      return turn('- A plan was approved. Source: https://example.com/a');
    };
    await runRoutine(ticId, record);
    const everything = JSON.stringify(sent);
    expect(everything).not.toContain('SECRET-7731');
    expect(everything).not.toContain('MAIL-SECRET-4420');
    expect(everything).toContain('council planning');
  });

  it('opens only pages that a search in the same run returned, and lists the pages it read as sources', async () => {
    const record = await turnOnResearch(['council planning']);
    let step = 0;
    const results: string[] = [];
    hooks.turn = async (messages) => {
      step += 1;
      const last = messages.at(-1);
      if (last?.role === 'tool') results.push(...(last.toolResults ?? []).map((result) => result.content));
      if (step === 1) return turn('', [
        { id: 'c1', name: 'research_read', input: { url: 'https://example.com/never-searched' } },
        { id: 'c2', name: 'research_search', input: { query: 'council planning' } },
      ]);
      if (step === 2) return turn('', [{ id: 'c3', name: 'research_read', input: { url: 'https://example.com/a' } }]);
      return turn('A plan was approved. Source: https://example.com/a');
    };
    await runRoutine(ticId, record);
    expect(results[0]).toContain('Only pages from this run');
    const thread = await readThread(ticId);
    const digest = thread.filter((entry) => entry.digest === 'research');
    expect(digest).toHaveLength(1);
    expect(digest[0]?.untrusted).toBe(true);
    expect(digest[0]?.text).toContain('Sources read:\n- https://example.com/a');
  });

  it('is off until turned on, and a run while off calls no model', async () => {
    const record = await turnOnResearch(['council planning']);
    await changeSettings(ticId, { research: null });
    await syncBuiltInRoutines(ticId);
    expect((await listRoutines(ticId)).some((item) => item.kind === 'research')).toBe(false);
    let called = false;
    hooks.turn = async () => {
      called = true;
      return turn('should not run');
    };
    const outcome = await runRoutine(ticId, record);
    expect(outcome.outcome).toBe('skipped');
    expect(called).toBe(false);
  });
});
