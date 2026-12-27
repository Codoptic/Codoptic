import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushUsage, forgetUsageBefore, localDay, recordUsage, resetUsageForTests, usageReport, usageRows, dayOffset } from '../ledger';
import { recordModelReply } from '../record';
import { usageScope } from '../scope';
import type { UsageEntry } from '../types';

const setupState = process.env.CODOPTIC_STATE_DIR;
const setupZone = process.env.TZ;
let stateDir: string;
const ALL = { days: 36_500 };

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'usage-ledger-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  resetUsageForTests();
});

afterEach(async () => {
  resetUsageForTests();
  if (setupZone === undefined) delete process.env.TZ;
  else process.env.TZ = setupZone;
  await rm(stateDir, { recursive: true, force: true });
  if (setupState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = setupState;
});

function entry(overrides: Partial<UsageEntry> = {}): UsageEntry {
  return { at: Date.now(), kind: 'chat', agent: 'codoptic', provider: 'openai', model: 'gpt-test', inputTokens: 100, outputTokens: 50, estimated: false, ...overrides };
}

describe('usage ledger', () => {
  it('a reply asked for deep inside a run belongs to that run, unless it says otherwise', async () => {
    const reply = { provider: 'nvidia', model: 'm', estimatedInput: 4, estimatedOutput: 1 };
    await usageScope.run({ project: 'Shop', runId: 'run-1', sessionId: 's' }, async () => {
      await Promise.resolve();
      recordModelReply({ ...reply, context: { kind: 'check' } });
      recordModelReply({ ...reply, context: { kind: 'helper', project: 'Other' } });
    });
    recordModelReply({ ...reply, context: { kind: 'voice' } });
    flushUsage();
    expect(usageRows(ALL).map((row) => [row.kind, row.project || '']).sort()).toEqual([['check', 'Shop'], ['helper', 'Other'], ['voice', '']]);
  });

  it('one reply writes one row and adds one day', () => {
    recordUsage(entry({ runId: 'run-1', project: 'Shop', tools: ['read_file', 'edit_file'] }));
    flushUsage();
    const rows = usageRows(ALL);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'chat', model: 'gpt-test', project: 'Shop', inputTokens: 100, outputTokens: 50, tools: ['read_file', 'edit_file'] });
    const report = usageReport({ days: 3 });
    expect(report.days).toHaveLength(3);
    expect(report.totals).toMatchObject({ tokens: 150, replies: 1, toolCalls: 2, runs: 1, activeDays: 1 });
    expect(report.streak.current).toBe(1);
  });

  it('queues the write and returns at once', () => {
    recordUsage(entry());
    // Nothing is on disk until the queue is written; a read writes it first.
    expect(usageRows(ALL)).toHaveLength(1);
  });

  it('keeps each row on the day it happened, across a change of time zone', () => {
    // 14:30 UTC on 26 Dec is 01:30 on 27 Dec in Sydney (UTC+11 in December).
    const at = Date.UTC(2026, 11, 26, 14, 30);
    process.env.TZ = 'Australia/Sydney';
    expect(localDay(at)).toBe('2026-12-27');
    recordUsage(entry({ at }));
    flushUsage();
    process.env.TZ = 'UTC';
    expect(localDay(at)).toBe('2026-12-26');
    expect(usageRows(ALL)[0]?.day).toBe('2026-12-27');
  });

  it('counts an hour either side of midnight on the day of the Mac clock', () => {
    process.env.TZ = 'Australia/Sydney';
    const before = new Date(2025, 5, 14, 23, 30).getTime();
    const after = new Date(2025, 5, 15, 0, 30).getTime();
    recordUsage(entry({ at: before }));
    recordUsage(entry({ at: after }));
    flushUsage();
    expect(usageRows(ALL).map((row) => row.day)).toEqual(['2025-06-14', '2025-06-15']);
  });

  it('keeps the counts when the session they came from is gone', async () => {
    recordUsage(entry({ sessionId: 'session-gone', runId: 'run-gone' }));
    flushUsage();
    // The event logs of a deleted session are removed; nothing about usage is.
    const events = path.join(stateDir, '_events');
    await mkdir(events, { recursive: true });
    await writeFile(path.join(events, 'run-gone.jsonl'), '{}\n');
    await rm(events, { recursive: true, force: true });
    resetUsageForTests();
    expect(usageRows(ALL)).toHaveLength(1);
    expect(usageRows(ALL)[0]).not.toHaveProperty('sessionId');
  });

  it('never writes a money figure for a plan, a local model or FreeRouter', () => {
    recordUsage(entry({ provider: 'freerouter', usd: 3 }));
    recordUsage(entry({ provider: 'local', usd: 3 }));
    recordUsage(entry({ provider: 'anthropic', usd: 3 }));
    flushUsage();
    const byProvider = Object.fromEntries(usageReport(ALL).models.map((model) => [model.provider, model.usd]));
    expect(byProvider).toMatchObject({ freerouter: 0, local: 0, anthropic: 3 });
  });

  it('forgets only the usage before the day given', () => {
    const today = Date.now();
    const yesterday = new Date(today - 86_400_000 * 1.2).getTime();
    recordUsage(entry({ at: yesterday, model: 'old' }));
    recordUsage(entry({ at: today, model: 'new' }));
    flushUsage();
    const cut = localDay(today);
    const removed = forgetUsageBefore(cut);
    expect(removed).toBeGreaterThan(0);
    expect(usageRows(ALL).map((row) => row.model)).toEqual(['new']);
  });

  it('refuses a day that is not a date', () => {
    expect(() => forgetUsageBefore('yesterday')).toThrow();
  });

  it('keeps a damaged file aside and starts a new one', async () => {
    await writeFile(path.join(stateDir, 'usage.sqlite'), 'this is not a database at all, just text that fills the file out');
    recordUsage(entry());
    flushUsage();
    expect(usageRows(ALL)).toHaveLength(1);
    const { readdir } = await import('node:fs/promises');
    const names = await readdir(stateDir);
    expect(names.some((name) => name.startsWith('usage.sqlite.corrupt-'))).toBe(true);
  });

  it('marks a reply counted from the text as an estimate', () => {
    recordModelReply({ provider: 'openai', model: 'gpt-test', estimatedInput: 40, estimatedOutput: 10 });
    flushUsage();
    expect(usageRows(ALL)[0]).toMatchObject({ inputTokens: 40, outputTokens: 10, estimated: true });
    expect(usageReport(ALL).totals.estimatedShare).toBe(1);
  });

  it('keeps cached tokens when the provider says how many', () => {
    recordModelReply({ provider: 'anthropic', model: 'claude-test', usage: { promptTokens: 1000, completionTokens: 20, cachedTokens: 800 }, estimatedInput: 0, estimatedOutput: 0 });
    flushUsage();
    expect(usageRows(ALL)[0]).toMatchObject({ cachedTokens: 800, estimated: false });
  });

  it('writes nowhere under test unless a state folder is named', () => {
    delete process.env.CODOPTIC_STATE_DIR;
    resetUsageForTests();
    recordUsage(entry());
    flushUsage();
    expect(usageRows(ALL)).toEqual([]);
  });

  it('steps a day across a year end by the calendar', () => {
    expect(dayOffset('2026-12-31', 1)).toBe('2027-01-01');
    expect(dayOffset('2027-01-01', -1)).toBe('2026-12-31');
  });
});
