import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeSource, importReport, sourcesState } from '../import/api';
import { importHome } from '../import/home';
import { scanNow, scanState, startScan } from '../import/scan';
import { noteOwnSession, resetImportStoreForTests, sourceMeta, turnOn, turnOff } from '../import/store';
import { hashName } from '../import/sources';
import { recordUsage, resetUsageForTests } from '../ledger';
import { usageView } from '../api';
import { refreshStale, STALE_AFTER_MS } from '../combined';

/** Fixture logs in a temporary home. Nothing here reads the person's own folders. */

const setup = {
  state: process.env.CODOPTIC_STATE_DIR,
  home: process.env.CODOPTIC_IMPORT_HOME,
};
let root: string;
let home: string;
const MARKER = 'PROMPT-MARKER-DO-NOT-STORE';
const now = new Date();
const stamp = (offsetMs = 0) => new Date(now.getTime() + offsetMs).toISOString();

const claudeLine = (overrides: Record<string, unknown>) => JSON.stringify({ type: 'assistant', timestamp: stamp(), cwd: '/Users/x/Projects/Shop', sessionId: 'sess-1', message: { id: 'msg_A', model: 'claude-haiku-5-5', usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 20 } }, ...overrides });

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'import-sources-'));
  home = path.join(root, 'home');
  process.env.CODOPTIC_STATE_DIR = path.join(root, 'state');
  process.env.CODOPTIC_IMPORT_HOME = home;
  resetUsageForTests();
  resetImportStoreForTests();

  const claudeDir = path.join(home, '.claude', 'projects', '-Users-x-Projects-Shop');
  await mkdir(path.join(claudeDir, 'subagents'), { recursive: true });
  await writeFile(
    path.join(claudeDir, 'sess-1.jsonl'),
    [
      JSON.stringify({ type: 'user', timestamp: stamp(), message: { role: 'user', content: MARKER } }),
      claudeLine({}),
      claudeLine({}),
      claudeLine({ sessionId: 'sess-1', message: { id: 'msg_B', model: 'claude-haiku-5-5', usage: { input_tokens: 7, output_tokens: 3 } } }),
      claudeLine({ message: { id: 'msg_S', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } }),
      '{"type":"assistant","message":{"usage": not json',
    ].join('\n') + '\n',
  );
  await writeFile(
    path.join(claudeDir, 'subagents', 'sub-1.jsonl'),
    [
      // The same reply as msg_A, copied into a sub-agent's file: it must count once.
      claudeLine({ sessionId: 'sess-sub' }),
      claudeLine({ sessionId: 'sess-sub', message: { id: 'msg_C', model: 'claude-haiku-5-5', usage: { input_tokens: 1, cache_read_input_tokens: 50, output_tokens: 4 } } }),
    ].join('\n') + '\n',
  );

  const codexDir = path.join(home, '.codex', 'sessions', '2026', '01', '01');
  await mkdir(codexDir, { recursive: true });
  const tokenCount = (input: number, output: number, cached: number, offset: number, info: 'normal' | 'none' = 'normal') =>
    JSON.stringify({
      type: 'event_msg',
      timestamp: stamp(offset),
      payload: info === 'none' ? { type: 'token_count', info: null } : {
        type: 'token_count',
        info: {
          total_token_usage: { input_tokens: input, output_tokens: output, cached_input_tokens: cached, cache_write_input_tokens: 0, total_tokens: input + output },
          last_token_usage: { input_tokens: input, output_tokens: output, cached_input_tokens: cached, cache_write_input_tokens: 0 },
        },
      },
    });
  await writeFile(
    path.join(codexDir, 'rollout-1.jsonl'),
    [
      JSON.stringify({ type: 'session_meta', timestamp: stamp(), payload: { id: 'cx-1', cwd: '/Users/x/Projects/Api' } }),
      JSON.stringify({ type: 'turn_context', timestamp: stamp(), payload: { model: 'gpt-6-luna' } }),
      tokenCount(100, 20, 10, 0),
      tokenCount(100, 20, 10, 1),
      tokenCount(250, 50, 30, 2),
      tokenCount(0, 0, 0, 3, 'none'),
      JSON.stringify({ type: 'turn_context', timestamp: stamp(), payload: { model: 'gpt-6-sol' } }),
      tokenCount(40, 5, 0, 4),
    ].join('\n') + '\n',
  );

  const cursorDir = path.join(home, '.cursor', 'projects', 'Users-x-Downloads-Axion-meeting', 'agent-transcripts', 'conv-1');
  await mkdir(cursorDir, { recursive: true });
  await writeFile(path.join(cursorDir, 'conv-1.jsonl'), JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: MARKER }] } }) + '\n');
});

afterEach(async () => {
  resetImportStoreForTests();
  resetUsageForTests();
  await rm(root, { recursive: true, force: true });
  if (setup.state === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = setup.state;
  if (setup.home === undefined) delete process.env.CODOPTIC_IMPORT_HOME;
  else process.env.CODOPTIC_IMPORT_HOME = setup.home;
});

const agentOf = (report: ReturnType<typeof importReport>, agent: string) => report.agents.find((item) => item.agent === agent);

describe('importing other agents’ usage', () => {
  it('is off by default: nothing is read and nothing is stored until a source is turned on', async () => {
    expect(importHome()).toBe(home);
    const state = sourcesState();
    expect(state.sources.every((source) => !source.enabled && source.rows === 0)).toBe(true);
    expect(await scanNow(['claude-code', 'codex', 'cursor'])).toEqual([]);
    expect(importReport(7).totals.tokens).toBe(0);
  });

  it('reads Claude Code replies once each, even when a sub-agent file repeats one', async () => {
    turnOn('claude-code', Date.now());
    const outcomes = await scanNow(['claude-code']);
    expect(outcomes[0]).toMatchObject({ filesRead: 2, filesCached: 0, filesFailed: 0 });
    const claude = agentOf(importReport(7), 'claude-code');
    expect(claude).toMatchObject({ replies: 3, input: 173, output: 27, tokens: 200, cacheRead: 150, cacheWrite: 5, sessions: 2, measure: 'tokens' });
    expect(claude?.projects).toEqual([{ project: 'Shop', tokens: 200, sessions: 2 }]);
    expect(claude?.models).toEqual([{ model: 'claude-haiku-5-5', tokens: 200, replies: 3 }]);
  });

  it('a rescan reads only the files that changed', async () => {
    turnOn('claude-code', Date.now());
    await scanNow(['claude-code']);
    const second = await scanNow(['claude-code']);
    expect(second[0]).toMatchObject({ filesRead: 0, filesCached: 2 });
    await appendFile(path.join(home, '.claude', 'projects', '-Users-x-Projects-Shop', 'sess-1.jsonl'), claudeLine({ message: { id: 'msg_D', model: 'claude-haiku-5-5', usage: { input_tokens: 2, output_tokens: 1 } } }) + '\n');
    const third = await scanNow(['claude-code']);
    expect(third[0]).toMatchObject({ filesRead: 1, filesCached: 1 });
    expect(agentOf(importReport(7), 'claude-code')).toMatchObject({ replies: 4, tokens: 203 });
  });

  it('turns Codex cumulative counters into per-reply counts, skipping repeats and handling a reset', async () => {
    turnOn('codex', Date.now());
    await scanNow(['codex']);
    const codex = agentOf(importReport(7), 'codex');
    // 100/20, then 150/30 more, then a reset to 40/5 which counts as the last turn as it stands.
    expect(codex).toMatchObject({ replies: 3, input: 290, output: 55, cacheRead: 30, tokens: 345, sessions: 1 });
    expect(codex?.models.map((item) => item.model).sort()).toEqual(['gpt-6-luna', 'gpt-6-sol']);
    expect(codex?.projects).toEqual([{ project: 'Api', tokens: 345, sessions: 1 }]);
  });

  it('estimates Cursor tokens from the text of a conversation', async () => {
    turnOn('cursor', Date.now());
    await scanNow(['cursor']);
    const cursor = agentOf(importReport(7), 'cursor');
    // The fixture holds one message of 26 characters from the person, and no reply.
    expect(cursor).toMatchObject({ measure: 'estimate', input: 7, output: 0, replies: 0, sessions: 1, activeDays: 1 });
    expect(cursor?.projects).toEqual([{ project: 'Downloads-Axion-meeting', tokens: 7, sessions: 1 }]);
  });

  it('turning a source off removes its numbers and its file record; turning it on again reads it afresh', async () => {
    turnOn('claude-code', Date.now());
    turnOn('codex', Date.now());
    await scanNow(['claude-code', 'codex']);
    expect(importReport(7).totals.tokens).toBeGreaterThan(0);
    const removed = turnOff('claude-code');
    expect(removed).toBeGreaterThan(0);
    const report = importReport(7);
    expect(agentOf(report, 'claude-code')).toBeUndefined();
    expect(agentOf(report, 'codex')).toBeDefined();
    expect(sourceMeta('claude-code')).toMatchObject({ enabled: false, lastScanAt: expect.any(Number) });
    turnOn('claude-code', Date.now());
    expect((await scanNow(['claude-code']))[0]).toMatchObject({ filesRead: 2, filesCached: 0 });
  });

  it('a source that cannot be read is refused with a reason, and unknown or bad requests are named', async () => {
    const gemini = changeSource({ action: 'enable', source: 'gemini' });
    expect(gemini.status).toBe(409);
    expect((await gemini.json()).error.code).toBe('not_supported');
    expect(changeSource({ action: 'enable', source: 'nope' }).status).toBe(400);
    expect(changeSource({ action: 'rescan', source: 'claude-code' }).status).toBe(409);
    expect(changeSource({ action: 'launch' }).status).toBe(400);
    expect(changeSource({ action: 'enable', source: 'codex', extra: true }).status).toBe(400);
  });

  it('enable and rescan answer at once and scan in the background', async () => {
    const response = changeSource({ action: 'enable', source: 'codex' });
    expect(response.status).toBe(200);
    expect((await response.json()).started).toBe(true);
    // A second request while the scan runs does not start another.
    expect(startScan({ sources: ['codex'] }).started).toBe(false);
    for (let tries = 0; tries < 200 && scanState('codex').status !== 'idle'; tries++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(scanState('codex')).toMatchObject({ status: 'idle', lastFilesRead: 1 });
  });

  it('keeps the record free of message text, paths and raw session ids', async () => {
    turnOn('claude-code', Date.now());
    turnOn('cursor', Date.now());
    await scanNow(['claude-code', 'cursor']);
    const file = path.join(root, 'state', 'usage-sources.sqlite');
    const bytes = (await readFile(file)).toString('latin1');
    expect(bytes).not.toContain(MARKER);
    expect(bytes).not.toContain('sess-1');
    expect(bytes).not.toContain('/Users/x');
    expect(bytes).not.toContain('conv-1');
  });

  it('reports every day of the range, and a combined figure that says how runs are counted', async () => {
    turnOn('claude-code', Date.now());
    await scanNow(['claude-code']);
    const report = importReport(5);
    expect(report.days).toHaveLength(5);
    expect(report.days.at(-1)?.tokens).toBe(200);
    expect(report.combined.tokens).toBe(report.totals.tokens + report.ledger.tokens);
    expect(report.combined.overlapNote).toContain('counted once');
  });
});

describe('the report with every agent counted', () => {
  const view = (extra: Record<string, unknown> = {}) => usageView({ days: 7, ...extra } as Parameters<typeof usageView>[0]);

  it('adds what the logs hold to what Codoptic recorded, and can show only Codoptic', async () => {
    recordUsage({ at: Date.now(), kind: 'chat', agent: 'codoptic', provider: 'nvidia', model: 'nemotron', project: 'Shop', inputTokens: 1000, outputTokens: 100 });
    expect(view().elsewhere).toBeUndefined();
    turnOn('claude-code', Date.now());
    turnOn('codex', Date.now());
    await scanNow(['claude-code', 'codex']);

    const own = view({ scope: 'own' });
    expect(own.totals.tokens).toBe(1100);
    expect(own.elsewhere).toBeUndefined();

    const all = view();
    const logs = importReport(7).totals;
    expect(all.totals.tokens).toBe(1100 + logs.tokens);
    expect(all.elsewhere).toEqual({ agents: ['claude-code', 'codex'], tokens: logs.tokens });
    expect(all.totals.replies).toBe(1 + logs.replies);
    const today = all.days.at(-1)!;
    expect(today.byKind).toEqual({ chat: 1100, elsewhere: logs.tokens });
    expect(today.byAgent.codoptic).toBe(1100);
    expect(today.byAgent['claude-code']! + today.byAgent.codex!).toBe(logs.tokens);
    expect(today.cachedTokens).toBeGreaterThan(0);
    expect(all.choices.agents).toEqual(['claude-code', 'codex', 'codoptic']);
    expect(all.choices.models).toContain('claude-haiku-5-5');

    expect(view({ agent: 'codoptic' }).totals.tokens).toBe(1100);
    expect(view({ agent: 'claude-code' }).totals.tokens).toBe(all.agents.find((item) => item.agent === 'claude-code')!.tokens);
    expect(view({ kind: 'chat' }).totals.tokens).toBe(1100);
  });

  it('counts a session Codoptic ran once: under Codoptic, not again from the agent’s log', async () => {
    turnOn('claude-code', Date.now());
    await scanNow(['claude-code']);
    const before = view().totals.tokens;
    noteOwnSession('claude-code', hashName('sess-sub'));
    const after = view().totals.tokens;
    // msg_C is the only reply of that session: 1 + 50 read from cache, and 4 written.
    expect(before - after).toBe(55);
    expect(importReport(7).totals.tokens).toBe(after);
  });

  it('reads the logs again only when the last read is old', async () => {
    turnOn('claude-code', Date.now());
    await scanNow(['claude-code']);
    expect(refreshStale(Date.now())).toBe(false);
    expect(refreshStale(Date.now() + STALE_AFTER_MS + 1)).toBe(true);
    await vi.waitFor(() => expect(scanState('claude-code').status).toBe('idle'));
  });
});
