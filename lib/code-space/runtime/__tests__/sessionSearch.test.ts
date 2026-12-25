// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ContextLedgerRecord } from '@/lib/code-space/domain/types';
import type { HistoryData } from '../learning/sessionSearch';
import { excerptAround, MAX_TERMS, queryTerms, searchProjectHistory } from '../learning/sessionSearch';

// Search over earlier runs of one project: scoped, read-only, secrets removed before matching, and never the current run.

const SECRET = 'sk-abcdefghijklmnopqrstuvwxyz123456';

function run(runId: string, projectRoot: string, request: string, startedAt: number): HistoryData['runs'][number] {
  return { runId, sessionId: `session_${runId}`, projectRoot, title: request, request, startedAt };
}

function entry(id: string, runId: string, kind: ContextLedgerRecord['kind'], summary: string, extra: Partial<ContextLedgerRecord> = {}): ContextLedgerRecord {
  return { id, runId, kind, summary, createdAt: 1, ...extra } as ContextLedgerRecord;
}

const data = {
  runs: [
    run('run_old', 'proj_a', 'Fix the seed script so it can run twice', 1_700_000_000_000),
    run('run_other', 'proj_b', 'Fix the seed script in another project', 1_800_000_000_000),
    run('run_now', 'proj_a', 'Seed script again', 1_900_000_000_000),
  ],
  contextLedgerEntries: [
    entry('e1', 'run_old', 'decision', 'Seed uses upsert keyed by email', { path: 'scripts/seed.ts' }),
    entry('e2', 'run_old', 'validation', `Connection string was ${SECRET} in the log`, { command: 'npm run seed' }),
    entry('e3', 'run_other', 'decision', 'Seed in the other project'),
    entry('e4', 'run_now', 'decision', 'Seed decision from the current run'),
    entry('e5', 'run_old', 'file_read', 'seed file read (not a record kind we search)'),
  ],
} as const;

describe('searchProjectHistory', () => {
  it('finds earlier runs of this project only, with the session and run ids', () => {
    const hits = searchProjectHistory({ runs: [...data.runs], contextLedgerEntries: [...data.contextLedgerEntries] }, { projectRoot: 'proj_a', excludeRunId: 'run_now', query: 'seed script' });
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) {
      expect(hit.runId).toBe('run_old');
      expect(hit.sessionId).toBe('session_run_old');
    }
  });

  it('never returns the current run, even when it matches', () => {
    const hits = searchProjectHistory({ runs: [...data.runs], contextLedgerEntries: [...data.contextLedgerEntries] }, { projectRoot: 'proj_a', excludeRunId: 'run_now', query: 'current run' });
    expect(hits.some((hit) => hit.runId === 'run_now')).toBe(false);
  });

  it('removes secrets before any excerpt is returned', () => {
    const hits = searchProjectHistory({ runs: [...data.runs], contextLedgerEntries: [...data.contextLedgerEntries] }, { projectRoot: 'proj_a', excludeRunId: 'run_now', query: 'connection string' });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.excerpt).not.toContain(SECRET);
  });

  it('requires most of the query words, not any one of them', () => {
    const hits = searchProjectHistory({ runs: [...data.runs], contextLedgerEntries: [...data.contextLedgerEntries] }, { projectRoot: 'proj_a', excludeRunId: 'run_now', query: 'seed banana kiwi mango' });
    expect(hits).toEqual([]);
  });

  it('returns nothing for an empty query, and caps the hits it returns', () => {
    expect(searchProjectHistory({ runs: [...data.runs], contextLedgerEntries: [] }, { projectRoot: 'proj_a', query: '   ' })).toEqual([]);
    const many = Array.from({ length: 30 }, (_, index) => run(`run_${index}`, 'proj_a', `seed topic ${index}`, index));
    const hits = searchProjectHistory({ runs: many, contextLedgerEntries: [] }, { projectRoot: 'proj_a', query: 'seed', limit: 500 });
    expect(hits.length).toBe(10);
  });

  it('keeps the query to a fixed number of words', () => {
    expect(queryTerms('a b c d e f g h i j k l').length).toBe(MAX_TERMS);
  });
});

describe('excerptAround', () => {
  it('shows a window around the match, with ellipses where text was cut', () => {
    const text = `${'lorem '.repeat(40)}the needle is here${' ipsum'.repeat(40)}`;
    const excerpt = excerptAround(text, text.toLowerCase(), 'needle');
    expect(excerpt).toContain('needle');
    expect(excerpt.startsWith('…')).toBe(true);
    expect(excerpt.endsWith('…')).toBe(true);
  });
});
