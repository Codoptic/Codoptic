import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkedConflicts, compareFindings } from '../report';
import { startResearch } from '../runs';
import type { ResearchRecord, ResearchSource } from '../types';
import { fakeModel, fakeWeb, hit, pickAll } from './fakes';

const QUOTE_A = 'Latency fell 40% after the change';
const QUOTE_B = 'Latency rose 12% after the change';
const PAGE_A = 'https://a.test/official';
const PAGE_B = 'https://b.test/blog';

function source(n: number, passages: string): ResearchSource {
  return { n, kind: 'web', title: `Source ${n}`, address: `https://s${n}.test/a`, date: '2026-03-02', status: 'read', passages, lanes: ['L1'] };
}

function recordWith(sources: ResearchSource[], findings: ResearchRecord['findings']): ResearchRecord {
  return {
    id: 'aaaaaaaaaaaa',
    question: 'How did latency change?',
    title: 'Latency',
    status: 'running',
    stage: 'checking',
    stopped: false,
    createdAt: 1,
    updatedAt: 1,
    pid: process.pid,
    outOfScope: [],
    lanes: [],
    sources,
    findings,
    claims: [],
    check: null,
    markdown: '',
    markedMarkdown: '',
    timings: {},
  };
}

/** Two sources that disagree: F1 is in source 1 and F2 in source 2, each quote in its own page text. */
function twoSources(): ResearchRecord {
  return recordWith(
    [source(1, `${QUOTE_A}. Other text.`), source(2, `${QUOTE_B}.`)],
    [
      { id: 'F1', lane: 'L1', statement: 'Latency fell 40%.', quote: QUOTE_A, source: 1 },
      { id: 'F2', lane: 'L1', statement: 'Latency rose 12%.', quote: QUOTE_B, source: 2 },
    ],
  );
}

const claimOn = (finding: string): ResearchRecord['claims'][number] => ({ id: `c-${finding}`, text: 'x', citations: [1], findings: [finding], status: 'supported', inBody: true });

const pair = (extra: Record<string, unknown> = {}) => ({ conflicts: [{ a: 'F1', aValue: 'fell 40%', b: 'F2', bValue: 'rose 12%', question: 'How did latency change?', follow: 'F1', why: 'Source 1 is the official report.', ...extra }] });

describe('checking the model’s comparison', () => {
  it('keeps a disagreement that the stored ids and quotes back, with the side the report follows', () => {
    const record = twoSources();
    record.claims = [claimOn('F1')];
    const [c] = checkedConflicts(pair(), record);
    expect(c).toMatchObject({ id: 'D1', question: 'How did latency change?', follow: 'F1', why: 'Source 1 is the official report.' });
    expect(c!.sides.map((s) => [s.finding, s.source])).toEqual([['F1', 1], ['F2', 2]]);
  });

  it('refuses an id that is not a stored finding', () => {
    expect(checkedConflicts(pair({ b: 'F9' }), twoSources())).toEqual([]);
  });

  it('refuses a pair from one source, which is not a disagreement between sources', () => {
    const record = twoSources();
    record.findings[1]!.source = 1;
    expect(checkedConflicts(pair(), record)).toEqual([]);
  });

  it('refuses a side whose quote is not in its source’s stored text', () => {
    const record = twoSources();
    record.sources[1]!.passages = 'The text changed after the page was read.';
    expect(checkedConflicts(pair(), record)).toEqual([]);
  });

  it('says what the report rests on, whatever the model says, and drops a reason for the other side', () => {
    const record = twoSources();
    record.claims = [claimOn('F2')];
    expect(checkedConflicts(pair(), record)[0]).toMatchObject({ follow: 'F2', why: '' });
    // A report that uses both follows neither.
    record.claims = [claimOn('F1'), claimOn('F2')];
    expect(checkedConflicts(pair(), record)[0]).toMatchObject({ follow: null, why: '' });
  });

  it('leaves the disagreement open when the follow id is neither side', () => {
    const [c] = checkedConflicts(pair({ follow: 'F7' }), twoSources());
    expect(c!.follow).toBeNull();
  });

  it('keeps one entry per pair, however often the model names it', () => {
    const reply = { conflicts: [{ a: 'F1', aValue: '40%', b: 'F2', bValue: '12%', question: 'q', follow: 'none', why: '' }, { a: 'F2', aValue: '12%', b: 'F1', bValue: '40%', question: 'q', follow: 'none', why: '' }] };
    expect(checkedConflicts(reply, twoSources())).toHaveLength(1);
  });

  it('refuses a side whose value its finding does not give, a missing value, and two equal values', () => {
    expect(checkedConflicts(pair({ bValue: 'rose 15%' }), twoSources())).toEqual([]);
    expect(checkedConflicts(pair({ aValue: '' }), twoSources())).toEqual([]);
    expect(checkedConflicts(pair({ same: false }), twoSources())).toEqual([]);
    expect(checkedConflicts(pair({ aValue: 'changed', bValue: 'changed' }), twoSources())).toEqual([]);
  });

  it('ignores a reply that is not JSON', () => {
    expect(checkedConflicts(null, twoSources())).toEqual([]);
  });
});

describe('comparing findings with the model', () => {
  it('asks nothing when the findings come from one source', async () => {
    const record = recordWith([source(1, QUOTE_A)], [{ id: 'F1', lane: 'L1', statement: 'x', quote: QUOTE_A, source: 1 }]);
    const { model, calls } = fakeModel({ compare: JSON.stringify(pair()) });
    expect(await compareFindings(record, { model, ...fakeWeb().deps }, undefined)).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('adds nothing when the model finds the values equal', async () => {
    const { model, calls } = fakeModel({ compare: '{"conflicts":[]}' });
    expect(await compareFindings(twoSources(), { model, ...fakeWeb().deps }, undefined)).toEqual([]);
    expect(calls[0]?.label).toBe('compare');
  });

  it('checks the model reply before keeping any of it', async () => {
    const { model } = fakeModel({ compare: JSON.stringify({ conflicts: [{ a: 'F1', b: 'F99', question: 'q', follow: 'F1', why: '' }] }) });
    expect(await compareFindings(twoSources(), { model, ...fakeWeb().deps }, undefined)).toEqual([]);
  });
});

describe('a run reports disagreement between its sources', () => {
  let dir: string;
  let previous: string | undefined;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'research-compare-'));
    previous = process.env.CODOPTIC_STATE_DIR;
    process.env.CODOPTIC_STATE_DIR = dir;
  });
  afterEach(async () => {
    if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });

  const idFor = (user: string, statement: string) => user.match(new RegExp(`(F\\d+) \\(source \\d+[^)]*\\): ${statement}`))![1];
  const pages = { [PAGE_A]: { title: 'Official', text: `${QUOTE_A}, the team said.`, date: '2026-03-02' }, [PAGE_B]: { title: 'Blog', text: `${QUOTE_B}, a reader said.`, date: '2026-02-11' } };
  const hits = { q1: [hit(PAGE_A, 'Official')], q2: [hit(PAGE_B, 'Blog')] };
  const replies = {
    choose: pickAll,
    notes: (user: string) => {
      const n = Number(user.match(/Source \[(\d+)\]/)![1]);
      const quote = user.includes(QUOTE_A) ? QUOTE_A : QUOTE_B;
      const statement = quote === QUOTE_A ? 'Latency fell 40%.' : 'Latency rose 12%.';
      return JSON.stringify({ findings: [{ statement, quote, source: n }], nextQueries: [], done: true });
    },
    write: (user: string) => `# Latency\n\n## Result\nLatency fell 40% after the change [${idFor(user, 'Latency fell')}].`,
    judge: (user: string) => JSON.stringify({ verdicts: [...user.matchAll(/Claim (c\d+):/g)].map((m) => ({ id: m[1], verdict: 'supported', note: '' })) }),
    compare: (user: string) => JSON.stringify({ conflicts: [{ a: idFor(user, 'Latency fell'), aValue: '40%', b: idFor(user, 'Latency rose'), bValue: '12%', same: true, question: 'How did latency change?', follow: idFor(user, 'Latency fell'), why: 'The team reported it.' }] }),
  };

  function run(extra: Partial<Record<'compare', string | ((u: string) => string)>> = {}) {
    const { model } = fakeModel({ ...replies, ...extra } as Parameters<typeof fakeModel>[0]);
    const web = fakeWeb({ hits, pages });
    return startResearch({ question: 'How did latency change?', deps: { model, ...web.deps } }).done;
  }

  it('puts both values, their sources and the followed side under "Sources disagree"', async () => {
    const record = await run();
    expect(record.status).toBe('complete');
    expect(record.conflicts).toHaveLength(1);
    expect(record.markdown).toContain('## Sources disagree');
    expect(record.markdown).toMatch(/Latency fell 40%\.[^\n]*against[^\n]*Latency rose 12%\./);
    expect(record.markdown).toContain('The report follows source');
  });

  it('still completes the report when the comparison fails, and says nothing about disagreement', async () => {
    const record = await run({ compare: () => { throw new Error('The model is down.'); } });
    expect(record.status).toBe('complete');
    expect(record.conflicts).toEqual([]);
    expect(record.markdown).not.toContain('## Sources disagree');
  });
});
