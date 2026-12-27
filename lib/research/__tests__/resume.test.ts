import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resumeAfterRestart, resumeRun, unfinishedLike } from '../runs';
import { loadRecord, newRecordId, saveRecord } from '../store';
import type { Lane, ResearchRecord } from '../types';
import { fakeModel, fakeWeb, hit, pickAll } from './fakes';

const PAGE = 'https://a.test/report';
const PAGE_TEXT = 'Latency fell 40% after the change, the team reported in March.';
const PAGE2 = 'https://b.test/followup';
const PAGE2_TEXT = 'The second team saw latency hold steady after the change.';
const DEAD_PID = 999_999_999;

let dir: string;
let previous: string | undefined;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'research-resume-'));
  previous = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(async () => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(dir, { recursive: true, force: true });
});

function lane(id: string, question: string, state: Lane['state'], query: string): Lane {
  return { id, question, settles: `${question} is answered`, firstQueries: [query], origin: 'plan', state, pagesRead: state === 'done' ? 1 : 0, rounds: 1 };
}

/** A report cut off half way: L1 finished and read PAGE, L2 was stopped before it searched. */
function cutOff(overrides: Partial<ResearchRecord> = {}): ResearchRecord {
  const now = Date.now();
  return {
    id: newRecordId(),
    question: 'How did latency change?',
    title: 'Latency',
    status: 'partial',
    stage: 'researching',
    stopped: true,
    createdAt: now,
    updatedAt: now,
    pid: DEAD_PID,
    outOfScope: [],
    lanes: [lane('L1', 'What happened in March?', 'done', 'q1'), lane('L2', 'What happened after?', 'stopped', 'q2')],
    sources: [{ n: 1, kind: 'web', title: 'Latency report', address: PAGE, date: '2026-03-02', status: 'read', passages: PAGE_TEXT, lanes: ['L1'] }],
    findings: [{ id: 'F1', lane: 'L1', statement: 'Latency fell 40%.', quote: 'Latency fell 40% after the change', source: 1 }],
    claims: [],
    check: null,
    markdown: '# Latency\n\nPartly written.',
    markedMarkdown: '# Latency\n\nPartly written.',
    timings: { plan: 10 },
    ...overrides,
  };
}

const webFor = () => fakeWeb({ hits: { q2: [hit(PAGE2, 'Followup')] }, pages: { [PAGE2]: { title: 'Followup', text: PAGE2_TEXT, date: '2026-04-01' } } });

describe('carrying on a report that was cut off', () => {
  it('keeps finished questions and their pages, researches the rest, and does not plan again', async () => {
    const stored = cutOff();
    await saveRecord(stored);
    const { model, calls } = fakeModel({ choose: pickAll });
    const web = webFor();
    const result = await resumeRun(stored.id, { model, ...web.deps });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = await result.handle.done;

    expect(web.searched).toEqual(['q2']);
    expect(web.read).not.toContain(PAGE);
    expect(calls.some((c) => c.label === 'plan')).toBe(false);
    expect(record.status).toBe('complete');
    expect(record.lanes.find((l) => l.id === 'L1')).toMatchObject({ state: 'done', question: 'What happened in March?' });
    expect(record.findings.map((f) => f.statement)).toContain('Latency fell 40%.');
    expect(record.lanes.find((l) => l.id === 'L2')?.state).toBe('done');
    expect(record.timings.plan).toBe(10);
  });

  it('goes on at the writer when the cut-off was while writing, without researching any question again', async () => {
    const stored = cutOff({ stage: 'writing', lanes: [lane('L1', 'What happened in March?', 'done', 'q1')] });
    await saveRecord(stored);
    const { model, calls } = fakeModel({});
    const web = webFor();
    const result = await resumeRun(stored.id, { model, ...web.deps });
    if (!result.ok) throw new Error('refused');
    const record = await result.handle.done;
    expect(web.searched).toEqual([]);
    expect(calls.some((c) => c.label === 'write')).toBe(true);
    expect(record.status).toBe('complete');
  });

  it('refuses a second carry-on while the first is running', async () => {
    const stored = cutOff();
    await saveRecord(stored);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { model } = fakeModel({ notes: async () => { await gate; return '{"findings":[],"nextQueries":[],"done":true}'; }, choose: pickAll });
    const first = await resumeRun(stored.id, { model, ...webFor().deps });
    expect(first.ok).toBe(true);
    const second = await resumeRun(stored.id, { model, ...webFor().deps });
    expect(second).toEqual({ ok: false, reason: 'running' });
    release();
    if (first.ok) expect((await first.handle.done).status).toBe('complete');
  });

  it('refuses a report another live process is writing', async () => {
    // A running record whose pid is this process: the process is alive, so the report is not abandoned.
    const stored = cutOff({ status: 'running', pid: process.pid });
    await saveRecord(stored);
    const { model } = fakeModel({});
    expect(await resumeRun(stored.id, { model, ...webFor().deps })).toEqual({ ok: false, reason: 'running' });
  });

  it('refuses a complete report and an unknown one', async () => {
    const complete = cutOff({ status: 'complete', stage: 'done', stopped: false });
    await saveRecord(complete);
    const { model } = fakeModel({});
    expect(await resumeRun(complete.id, { model, ...webFor().deps })).toEqual({ ok: false, reason: 'complete' });
    expect(await resumeRun('bbbbbbbbbbbb', { model, ...webFor().deps })).toEqual({ ok: false, reason: 'missing' });
  });
});

describe('after a restart', () => {
  const RUNNING = { status: 'running' as const, stopped: false, markdown: '', markedMarkdown: '' };

  it('goes on by itself with a report the restart cut off, on the model it ran on', async () => {
    const stored = cutOff({ ...RUNNING, ranOn: { providerId: 'nvidia', model: 'm' } });
    await saveRecord(stored);
    const { model } = fakeModel({ choose: pickAll });
    const asked: unknown[] = [];
    expect(await resumeAfterRestart(async (record) => { asked.push(record.ranOn); return { model, ...webFor().deps }; })).toEqual([stored.id]);
    expect(asked).toEqual([{ providerId: 'nvidia', model: 'm' }]);
    await vi.waitFor(async () => expect((await loadRecord(stored.id))?.status).toBe('complete'));
    expect((await loadRecord(stored.id))?.restarts).toBe(1);
  });

  it('leaves a waiting plan, an agent’s report, a report the person stopped and one tried three times', async () => {
    for (const extra of [{ ...RUNNING, stage: 'plan_ready' as const }, { ...RUNNING, byAgent: true }, {}, { ...RUNNING, restarts: 3 }]) await saveRecord(cutOff(extra));
    const { model } = fakeModel({});
    expect(await resumeAfterRestart(async () => ({ model, ...webFor().deps }))).toEqual([]);
  });

  it('does not search the web for a report that was limited to folders', async () => {
    const stored = cutOff({ web: false });
    await saveRecord(stored);
    const web = webFor();
    const result = await resumeRun(stored.id, { model: fakeModel({ choose: pickAll }).model, ...web.deps });
    if (result.ok) await result.handle.done;
    expect(result.ok).toBe(true);
    expect(web.searched).toEqual([]);
  });

  it('finds the unfinished report an agent asks for again, only for the same question and sources', async () => {
    const stored = cutOff({ byAgent: true, web: true, folders: ['docs'] });
    await saveRecord(stored);
    await saveRecord(cutOff());
    expect(await unfinishedLike(stored.question, true, ['docs'])).toBe(stored.id);
    expect(await unfinishedLike(stored.question, true, [])).toBeNull();
    expect(await unfinishedLike('Another question', true, ['docs'])).toBeNull();
  });
});
