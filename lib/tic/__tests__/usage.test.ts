/** Tic's usage: the per-part numbers add up to the day's total, the limit state, and the export's contents and secrets. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordUsage, resetUsageForTests, usageReport, usageTokensByTag } from '@/lib/analytics/ledger';
import { createRoutine } from '../routines';
import { saveSettings } from '../settings';
import { ticExport, ticUsage } from '../service';
import { appendEntry, firstTic, updateState } from '../store';
import { limitState, nextMidnight, routineTag, USAGE_TAG, usageLines } from '../usage';
import { exportFileName, exportMarkdown, memorySource } from '../exportMarkdown';
import { useStateDir } from './adversary-harness';
import { TIC_USAGE_PROJECT } from '../types';

vi.mock('../connectors/mcp', () => ({
  mcpTools: async () => [],
  serverCatalogue: async () => ({ built: [], failed: 0, remote: 0, waiting: 0, details: [] }),
  offerFrom: () => ({ tools: [], summary: [], details: [] }),
  appTools: async () => [],
}));
vi.mock('@/lib/remote/push', () => ({ pushToPhones: async () => 0 }));

useStateDir();

beforeEach(() => resetUsageForTests());
afterEach(() => resetUsageForTests());

/** One model reply recorded the way Tic records it: project Tic, tagged by the part of Tic it was for. */
const reply = (tag: string | null, tokens: number, at = Date.now()) => {
  const input = Math.floor(tokens * 0.6);
  recordUsage({ at, kind: 'chat', agent: 'codoptic', provider: 'local', model: 'm', project: TIC_USAGE_PROJECT, sessionId: tag ?? undefined, inputTokens: input, outputTokens: tokens - input, estimated: false });
};

describe('limitState', () => {
  it('is none with no limit, and never reached', () => {
    expect(limitState(999_999, null)).toEqual({ state: 'none', remaining: null, percent: null });
    expect(limitState(5, undefined).state).toBe('none');
  });

  it('is reached at the limit and above it, with nothing left', () => {
    expect(limitState(1000, 1000)).toMatchObject({ state: 'reached', remaining: 0, percent: 100 });
    expect(limitState(1500, 1000)).toMatchObject({ state: 'reached', remaining: 0, percent: 100 });
  });

  it('is near from 80 per cent, and ok below it', () => {
    expect(limitState(800, 1000)).toMatchObject({ state: 'near', remaining: 200, percent: 80 });
    expect(limitState(799, 1000)).toMatchObject({ state: 'ok', remaining: 201, percent: 80 });
  });
});

describe('nextMidnight', () => {
  it('is the start of the next local day', () => {
    const now = new Date(2026, 11, 28, 15, 30);
    expect(nextMidnight(now)).toBe(new Date(2026, 11, 29, 0, 0, 0, 0).getTime());
  });
});

describe('usageLines', () => {
  it('puts every token on one row, so the rows add up to the total', () => {
    const lines = usageLines(
      [{ tag: USAGE_TAG.brief, tokens: 10 }, { tag: USAGE_TAG.checkin, tokens: 20 }, { tag: routineTag('r1'), tokens: 30 }, { tag: routineTag('gone'), tokens: 5 }, { tag: USAGE_TAG.chat, tokens: 40 }, { tag: null, tokens: 7 }],
      [{ id: 'r1', kind: 'routine', title: 'Invoices', instruction: 'x', timing: { kind: 'daily', time: '07:30' }, enabled: true, createdAt: 0, nextAt: null, failures: 0 }],
    );
    expect(lines.reduce((sum, line) => sum + line.tokens, 0)).toBe(112);
    expect(lines.find((line) => line.key === routineTag('r1'))).toMatchObject({ label: 'Invoices', tokens: 30 });
    expect(lines.find((line) => line.key === routineTag('gone'))).toMatchObject({ label: 'Removed routine', tokens: 5 });
    expect(lines.find((line) => line.key === 'other')?.tokens).toBe(7);
  });
});

describe('ticUsage against the ledger', () => {
  it('has per-part numbers for the day that add up to the day total, and agrees with the figure the limit uses', async () => {
    const tic = await firstTic();
    const routineId = (await createRoutine(tic.id, { kind: 'routine', title: 'Invoices', instruction: 'List overdue invoices', timing: { kind: 'daily', time: '07:30' } })).id;

    reply(USAGE_TAG.brief, 1000);
    reply(USAGE_TAG.checkin, 300);
    reply(routineTag(routineId), 250);
    reply(routineTag(routineId), 50);
    reply(USAGE_TAG.chat, 2000);
    reply(USAGE_TAG.watch, 50);
    reply(null, 75);
    // Seven days back: in the week, not today.
    reply(USAGE_TAG.chat, 400, Date.now() - 3 * 24 * 60 * 60_000);

    const day = usageTokensByTag({ days: 1, project: TIC_USAGE_PROJECT });
    const dayTotal = day.reduce((sum, row) => sum + row.tokens, 0);
    const dayLines = usageLines(day, []);
    expect(dayTotal).toBe(3725);
    expect(dayLines.reduce((sum, line) => sum + line.tokens, 0)).toBe(dayTotal);
    expect(usageReport({ days: 1, project: TIC_USAGE_PROJECT }).totals.tokens).toBe(dayTotal);

    const usage = await ticUsage(tic.id);
    expect(usage.usedToday).toBe(dayTotal);
    expect(usage.week.find((line) => line.key === routineTag(routineId))).toMatchObject({ label: 'Invoices', tokens: 300 });
    expect(usage.week.find((line) => line.key === USAGE_TAG.chat)?.tokens).toBe(2400);
    expect(usage.weekTotal).toBe(dayTotal + 400);
    expect(usage.weekTotal).toBe(usage.week.reduce((sum, line) => sum + line.tokens, 0));
    expect(usage.limit).toBeNull();
    expect(usage.reading.state).toBe('none');
  });

  it('reads the limit as reached at and above the limit, with nothing left', async () => {
    const tic = await firstTic();
    await saveSettings(tic.id, { dailyTokens: 1000 });
    reply(USAGE_TAG.chat, 999);
    expect((await ticUsage(tic.id)).reading).toMatchObject({ state: 'near', remaining: 1 });
    reply(USAGE_TAG.chat, 1);
    const atLimit = await ticUsage(tic.id);
    expect(atLimit).toMatchObject({ usedToday: 1000, limit: 1000, reading: { state: 'reached', remaining: 0 } });
    reply(USAGE_TAG.chat, 500);
    expect((await ticUsage(tic.id)).reading).toMatchObject({ state: 'reached', remaining: 0, percent: 100 });
  });
});

describe('ticExport', () => {
  it('holds the memories and the conversation, marks outside words, and holds no secrets', async () => {
    const tic = await firstTic();
    await updateState(tic.id, (state) => {
      state.memory.push(
        { id: 'm1', text: 'I like the 7 am train', at: Date.parse('2026-12-01T10:00:00Z'), origin: 'you' },
        { id: 'm2', text: 'Their card number is in the email', at: Date.parse('2026-12-02T10:00:00Z'), origin: 'outside' },
      );
    });
    await appendEntry(tic.id, { role: 'you', text: 'Remember my key is sk_live_abcdefghijklmnop1234 and I like tea' });
    await appendEntry(tic.id, { role: 'tic', text: 'Noted.', untrusted: true });
    await appendEntry(tic.id, { role: 'you', text: 'api_key = abcdef1234567890XYZ' });

    const { fileName, markdown } = await ticExport(tic.id);
    expect(fileName).toMatch(/^tic-.+-\d{4}-\d{2}-\d{2}\.md$/);
    expect(markdown).toContain('## Memories');
    expect(markdown).toContain('I like the 7 am train');
    expect(markdown).toContain('Their card number is in the email');
    expect(markdown).toContain('From outside: Tic read this in words someone else wrote');
    expect(markdown).toContain('## Current conversation');
    expect(markdown).toContain('I like tea');
    expect(markdown).toContain('*From outside: these words were written by someone other than you.*');
    expect(markdown).not.toContain('sk_live_');
    expect(markdown).not.toContain('abcdef1234567890XYZ');
    expect(markdown).toContain('[REDACTED]');
  });

  it('exports only the facts that hold now, not one a newer fact replaced', async () => {
    const tic = await firstTic();
    await updateState(tic.id, (state) => {
      state.memory.push(
        { id: 'old1', text: 'I drink coffee in the mornings', at: Date.parse('2026-11-01T10:00:00Z'), origin: 'you', replacedBy: 'new1' },
        { id: 'new1', text: 'I drink tea in the mornings now', at: Date.parse('2026-12-05T10:00:00Z'), origin: 'you' },
      );
    });
    const { markdown } = await ticExport(tic.id);
    expect(markdown).toContain('I drink tea in the mornings now');
    expect(markdown).not.toContain('I drink coffee');
  });

  it('leaves out a private chat and does not read the settings', async () => {
    const tic = await firstTic();
    await appendEntry(tic.id, { role: 'you', text: 'Hello from a private chat', incognito: true, fresh: true });
    const { markdown } = await ticExport(tic.id);
    expect(markdown).toContain('The current chat is private, so it is not in this export.');
    expect(markdown).not.toContain('Hello from a private chat');
  });
});

describe('exportMarkdown helpers', () => {
  it('names the source of a memory in plain words', () => {
    expect(memorySource({ id: 'a', text: 'x', at: 0, origin: 'you' })).toBe('You told Tic');
    expect(memorySource({ id: 'a', text: 'x', at: 0, origin: 'tic', private: true })).toBe('Tic noted this from your mail, messages or files');
  });

  it('builds a file name from the Tic name and the date only', () => {
    expect(exportFileName('Mum & Dad’s Tic!', new Date(2026, 11, 28))).toBe('tic-mum-dad-s-tic-2026-12-28.md');
  });

  it('quotes message lines so a heading in a message cannot break the file', () => {
    const markdown = exportMarkdown({ name: 'Tic', exportedAt: new Date(2026, 0, 1), memory: [], privateChat: false, entries: [{ id: 'e', at: 0, role: 'you', text: '# Not a heading' }] });
    expect(markdown).toContain('> # Not a heading');
    expect(markdown).toContain('Nothing is remembered yet.');
  });
});
