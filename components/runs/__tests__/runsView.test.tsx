import { describe, expect, it } from 'vitest';
import type { BoardRun } from '../runsApi';
import { comparisonNeedsDecision, groupByDay, isFinished, matchesFilter, matchesQuery, needsYou, pageGroups, reviewNeedsLook } from '../runsView';

const NOW = new Date(2026, 11, 25, 15, 0).getTime();
const HOUR = 3_600_000;

function run(patch: Partial<BoardRun>): BoardRun {
  return {
    runId: patch.runId ?? 'r',
    sessionId: patch.sessionId ?? 'c-r',
    projectRoot: '/p',
    projectName: 'Demo',
    title: 'Fix the seed',
    mode: 'code',
    state: 'done',
    startedAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
    endedAt: NOW - HOUR,
    tokens: 0,
    turns: 0,
    live: false,
    approvals: [],
    ...patch,
  };
}

describe('what needs the person', () => {
  it('counts a pending approval or a waiting or interrupted run as needing you, and nothing else', () => {
    expect(needsYou(run({ approvals: [{ id: 'a', tool: 'shell', input: 'ls', forRun: 'action', atMac: false }] }))).toBe(true);
    expect(needsYou(run({ state: 'waiting' }))).toBe(true);
    expect(needsYou(run({ state: 'interrupted' }))).toBe(true);
    expect(needsYou(run({ state: 'working' }))).toBe(false);
    expect(needsYou(run({ state: 'interrupted', wentOn: true }))).toBe(false);
    expect(isFinished(run({ state: 'waiting', wentOn: true }))).toBe(true);
    expect(isFinished(run({ state: 'failed' }))).toBe(true);
  });

  it('filters the board by the chosen state', () => {
    const failed = run({ state: 'failed' });
    expect(matchesFilter(failed, 'failed')).toBe(true);
    expect(matchesFilter(failed, 'done')).toBe(false);
    expect(matchesFilter(failed, 'all')).toBe(true);
  });

  it('finds a run by title, project, model or note, and an empty search matches all', () => {
    const item = run({ title: 'Tidy imports', projectName: 'Atlas', model: 'fr-code', note: 'Waiting on the test step' });
    expect(matchesQuery(item, '')).toBe(true);
    expect(matchesQuery(item, 'atlas')).toBe(true);
    expect(matchesQuery(item, 'FR-CODE')).toBe(true);
    expect(matchesQuery(item, 'test step')).toBe(true);
    expect(matchesQuery(item, 'billing')).toBe(false);
  });

  it('counts reviews with a real finding and comparisons still waiting for a keep or a discard', () => {
    expect(reviewNeedsLook({ id: 'v', projectName: 'D', title: 't', state: 'done', stage: '', createdAt: 0, files: [], notReviewed: [], reviewers: { asked: 1, answered: 1 }, findings: [{ title: 'x', problem: 'y', severity: 'high', file: 'a', line: 1, ruling: 'real' }] })).toBe(true);
    const tries = [{ index: 0, providerId: 'p', model: 'm', state: 'done' as const, files: [{ path: 'a', added: 1, removed: 0 }], verified: true }];
    expect(comparisonNeedsDecision({ id: 'c', projectName: 'D', task: 't', createdAt: 0, tries })).toBe(true);
    expect(comparisonNeedsDecision({ id: 'c', projectName: 'D', task: 't', createdAt: 0, tries, kept: 0 })).toBe(false);
    expect(comparisonNeedsDecision({ id: 'c', projectName: 'D', task: 't', createdAt: 0, tries, discarded: true })).toBe(false);
  });
});

describe('finished runs by day', () => {
  it('puts the newest day first and names today and yesterday', () => {
    const groups = groupByDay(
      [run({ runId: 'old', endedAt: NOW - 3 * 86_400_000 }), run({ runId: 'today', endedAt: NOW - HOUR }), run({ runId: 'yesterday', endedAt: NOW - 30 * HOUR })],
      NOW,
    );
    expect(groups.map((group) => group.label).slice(0, 2)).toEqual(['Today', 'Yesterday']);
    expect(groups[0]!.runs.map((item) => item.runId)).toEqual(['today']);
    expect(groups).toHaveLength(3);
  });

  it('pages across days and keeps the heading of each day that is still shown', () => {
    const runs = Array.from({ length: 12 }, (_, i) => run({ runId: `t${i}`, endedAt: NOW - i * 60_000 }));
    const older = run({ runId: 'older', endedAt: NOW - 2 * 86_400_000 });
    const page = pageGroups(groupByDay([...runs, older], NOW), 10);
    expect(page.reduce((sum, group) => sum + group.runs.length, 0)).toBe(10);
    expect(page.map((group) => group.label)).toEqual(['Today']);
    const all = pageGroups(groupByDay([...runs, older], NOW), 13);
    expect(all.map((group) => group.runs.length)).toEqual([12, 1]);
  });
});
