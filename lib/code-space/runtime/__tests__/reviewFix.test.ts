import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runs = new Map<string, { state: string; sessionId: string; projectRoot: string; note?: string }>();
const threads = new Map<string, string>();

vi.mock('@/lib/code-space/runtime/runIndex', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/code-space/runtime/runIndex')>();
  return {
    ...actual,
    readRunRecord: async (runId: string) => {
      const run = runs.get(runId);
      return run ? { runId, projectName: 'app', title: '', mode: 'code', startedAt: 0, updatedAt: 0, tokens: 0, turns: 0, pid: 0, ...run } : null;
    },
  };
});
vi.mock('@/lib/code-space/runtime/runClients', () => ({ listActiveRuns: () => [] }));
vi.mock('@/lib/code-space/runtime/sessionThreadStore', () => ({
  loadSessionThread: async (sessionId: string) => {
    const content = threads.get(sessionId);
    return content === undefined ? null : { messages: [{ role: 'assistant', content }] };
  },
}));

const finding = (over: Partial<Record<string, unknown>> = {}) => ({
  title: 'Off by one', problem: 'The last row is dropped.', severity: 'high', file: 'lib/rows.ts', line: 12, ruling: 'real', unticked: false, ...over,
});

let dir: string;
const load = () => import('@/lib/code-space/runtime/reviewFix');
const store = () => import('@/lib/code-space/runtime/codeReview');

async function doneReview(extra: Record<string, unknown> = {}) {
  const { reviewStore } = await store();
  const now = Date.now();
  const id = Math.random().toString(16).slice(2, 14).padEnd(12, '0');
  await reviewStore.create({
    id, projectRoot: '/work/app', projectName: 'app', source: { kind: 'uncommitted' }, title: 'Uncommitted changes',
    state: 'done', stage: 'Finished', createdAt: now, updatedAt: now, pid: process.pid, files: ['lib/rows.ts'], notReviewed: [], reviewers: { asked: 1, answered: 1 },
    findings: [finding(), finding({ line: 40, severity: 'low', unticked: true }), finding({ line: 70, ruling: 'dismissed', unticked: true })],
    ...extra,
  } as never);
  return (await reviewStore.load(id))!;
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-fix-test-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  runs.clear();
  threads.clear();
  vi.resetModules();
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(dir, { recursive: true, force: true });
  vi.doUnmock('@/lib/code-space/runtime/detachedRun');
});

describe('starting a fix', () => {
  it('sends only the ticked real findings to one coding run and records which', async () => {
    const { startFix } = await load();
    const review = await doneReview();
    const start = vi.fn(async (_input: { mode: string; prompt: string }) => ({ ok: true as const, runId: 'run-1' }));
    expect(await startFix(review.id, start)).toEqual({ ok: true, runId: 'run-1' });
    expect(start).toHaveBeenCalledTimes(1);
    const sent = start.mock.calls[0]![0];
    expect(sent.mode).toBe('code');
    expect(sent.prompt).toContain('lib/rows.ts:12');
    expect(sent.prompt).not.toContain('lib/rows.ts:40');
    expect(sent.prompt).not.toContain('lib/rows.ts:70');
    const { loadReview } = await store();
    expect((await loadReview(review.id))!.fix).toMatchObject({ state: 'working', runId: 'run-1', indexes: [0] });
  });

  it('refuses when nothing is ticked, and when a fix is already running', async () => {
    const { startFix } = await load();
    const none = await doneReview({ findings: [finding({ unticked: true })] });
    expect(await startFix(none.id, vi.fn())).toMatchObject({ ok: false });
    const review = await doneReview();
    await startFix(review.id, vi.fn(async () => ({ ok: true as const, runId: 'run-2' })));
    const again = vi.fn();
    expect(await startFix(review.id, again)).toMatchObject({ ok: false });
    expect(again).not.toHaveBeenCalled();
  });
});

describe('reading the fixing run back', () => {
  it('gives each finding what the run said, and leaves an unticked one alone', async () => {
    const { startFix, loadReviewView } = await load();
    const review = await doneReview();
    await startFix(review.id, vi.fn(async () => ({ ok: true as const, runId: 'run-3' })));
    runs.set('run-3', { state: 'done', sessionId: 'sess-3', projectRoot: '/work/app' });
    threads.set('sess-3', 'All done.\n```json\n{"results":[{"n":1,"status":"fixed","reason":"Used <= now."}]}\n```');
    const settled = await loadReviewView(review.id);
    expect(settled!.fix).toMatchObject({ state: 'done' });
    expect(settled!.findings[0]).toMatchObject({ fixStatus: 'fixed', fixReason: 'Used <= now.' });
    expect(settled!.findings[1]!.fixStatus).toBeUndefined();
  });

  it('marks a run that did not finish as failed, with its reason on each finding', async () => {
    const { startFix, loadReviewView } = await load();
    const review = await doneReview();
    await startFix(review.id, vi.fn(async () => ({ ok: true as const, runId: 'run-4' })));
    runs.set('run-4', { state: 'stopped', sessionId: 'sess-4', projectRoot: '/work/app', note: 'Stopped by the person.' });
    const settled = await loadReviewView(review.id);
    expect(settled!.fix).toMatchObject({ state: 'failed', error: 'Stopped by the person.' });
    expect(settled!.findings[0]).toMatchObject({ fixStatus: 'not_fixed', fixReason: 'Stopped by the person.' });
  });

  it('says so when a finished run did not report on a finding', async () => {
    const { startFix, loadReviewView } = await load();
    const review = await doneReview();
    await startFix(review.id, vi.fn(async () => ({ ok: true as const, runId: 'run-7' })));
    runs.set('run-7', { state: 'done', sessionId: 'sess-7', projectRoot: '/work/app' });
    threads.set('sess-7', 'I looked and changed some things.');
    const settled = await loadReviewView(review.id);
    expect(settled!.fix?.state).toBe('done');
    expect(settled!.findings[0]).toMatchObject({ fixStatus: 'not_fixed', fixReason: 'The fixing run did not say what became of this finding.' });
  });

  it('leaves a run that is still going alone', async () => {
    const { startFix, loadReviewView } = await load();
    const review = await doneReview();
    await startFix(review.id, vi.fn(async () => ({ ok: true as const, runId: 'run-5' })));
    runs.set('run-5', { state: 'working', sessionId: 'sess-5', projectRoot: '/work/app' });
    const settled = await loadReviewView(review.id);
    expect(settled!.fix?.state).toBe('working');
    expect(settled!.findings[0]!.fixStatus).toBeUndefined();
  });
});

describe('ticking', () => {
  it('unticks and ticks a real finding, and refuses a ruled-out one', async () => {
    const { setFindingTicked } = await load();
    const review = await doneReview();
    expect(await setFindingTicked(review.id, 0, false)).toEqual({ ok: true });
    const { loadReview } = await store();
    expect((await loadReview(review.id))!.findings[0]!.unticked).toBe(true);
    expect(await setFindingTicked(review.id, 0, true)).toEqual({ ok: true });
    expect((await loadReview(review.id))!.findings[0]!.unticked).toBe(false);
    expect(await setFindingTicked(review.id, 2, true)).toMatchObject({ ok: false });
  });
});

describe('--fix typed', () => {
  it('starts the fix by itself once the review is done, and only once', async () => {
    const starts = vi.fn(async () => ({ ok: true as const, runId: 'run-6' }));
    vi.doMock('@/lib/code-space/runtime/detachedRun', () => ({ startDetachedRun: starts }));
    runs.set('run-6', { state: 'working', sessionId: 'sess-6', projectRoot: '/work/app' });
    const { loadReviewView } = await load();
    const review = await doneReview({ fixOnFinish: true });
    await loadReviewView(review.id);
    await loadReviewView(review.id);
    expect(starts).toHaveBeenCalledTimes(1);
    const { loadReview } = await store();
    expect((await loadReview(review.id))!.fix).toMatchObject({ state: 'working', runId: 'run-6' });
  });
});
