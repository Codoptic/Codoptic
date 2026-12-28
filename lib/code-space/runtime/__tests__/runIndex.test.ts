import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentEvent, type AgentEventType } from '../events';
import { askedFor, RESTART_HEADING } from '@/lib/code-space/clarificationAnswers';
import { copyRunRecord, listRunRecords, readRunRecord, RunRecorder, wentOn } from '../runIndex';

let dir: string;
const saved = process.env.CODOPTIC_STATE_DIR;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'run-index-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(async () => {
  process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true });
});

const recorder = (runId = 'run:1') => new RunRecorder({ runId, sessionId: 's', projectRoot: '/p', projectName: 'p', mode: 'code', request: '\n  Fix the login bug\nmore detail' });
const send = (target: RunRecorder, type: AgentEventType, payload: unknown = {}) => target.event(createAgentEvent({ type, runId: target.record.runId, payload }));

describe('run records', () => {
  it('follow the run from its own events, and name what it waits for', async () => {
    const run = recorder();
    send(run, 'run.created');
    expect(run.record).toMatchObject({ title: 'Fix the login bug', state: 'working' });
    send(run, 'tool.approval.required', { tool: 'run_command', toolCallId: 'c1' });
    expect(run.record).toMatchObject({ state: 'waiting', note: 'Approve or refuse: run_command' });
    send(run, 'tool.approved');
    expect(run.record).toMatchObject({ state: 'working', note: undefined });
    send(run, 'turn.retried', { waitMs: 2_000, reason: 'short' });
    expect(run.record.state).toBe('working');
    send(run, 'turn.retried', { waitMs: 60_000, reason: 'Every key is rate limited.' });
    expect(run.record).toMatchObject({ state: 'blocked', note: 'Every key is rate limited.' });
    send(run, 'model.turn', { promptTokens: 10, completionTokens: 5, provider: 'x', model: 'm' });
    send(run, 'run.completed', { status: 'verified', filesChanged: ['a', 'b'] });
    await run.close(false);
    const [saved] = await listRunRecords(() => false);
    expect(saved).toMatchObject({ state: 'done', filesChanged: 2, model: 'm' });
    expect(saved!.endedAt).toBeDefined();
  });

  it('keep a run that ended with a question as waiting, and close one that ended without a word', async () => {
    const asked = recorder('run:asked');
    send(asked, 'run.created');
    send(asked, 'run.completed', { status: 'awaiting_review', phase: 'awaiting_clarification' });
    await asked.close(false);
    const stopped = recorder('run:stopped');
    send(stopped, 'run.created');
    await stopped.close(true);
    const silent = recorder('run:silent');
    send(silent, 'run.created');
    await silent.close(false);
    const states = Object.fromEntries((await listRunRecords(() => false)).map((record) => [record.runId, record.state]));
    expect(states).toEqual({ 'run:asked': 'waiting', 'run:stopped': 'stopped', 'run:silent': 'failed' });
  });

  it('show a run nobody is running any more as interrupted, and one that is as working', async () => {
    const run = recorder();
    send(run, 'run.created');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await readdir(path.join(dir, '_runs'))).toHaveLength(1);
    expect((await listRunRecords(() => true))[0]!.state).toBe('working');
    expect((await listRunRecords(() => false))[0]!.state).toBe('interrupted');
  });
});

it('knows which unfinished runs were carried on by a later one, and leaves changes to review alone', () => {
  const at = (runId: string, sessionId: string, state: 'interrupted' | 'waiting' | 'done', startedAt: number, note?: string) => ({ ...recorder(runId).record, sessionId, state, startedAt, note });
  const runs = [
    at('cut', 'a', 'interrupted', 1), at('asked', 'a', 'waiting', 2, 'It has a question for you.'), at('review', 'a', 'waiting', 3, 'Its changes are ready for you to review.'), at('last', 'a', 'done', 4),
    at('alone', 'b', 'interrupted', 9),
  ];
  expect([...wentOn(runs)]).toEqual(['cut', 'asked']);
});

it('names a restarted run by what the person asked, not by the restart', () => {
  expect(askedFor([{ role: 'user', content: 'Fix the login bug' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: `${RESTART_HEADING} Carry on.` }])).toBe('Fix the login bug');
});

describe('run records are never dropped by age', () => {
  it('keeps all 305 runs, so the oldest conversation is still listed', async () => {
    for (let index = 0; index < 305; index += 1) {
      const run = new RunRecorder({ runId: `run:${index}`, sessionId: index === 0 ? 'oldest' : `s${index}`, projectRoot: '/p', projectName: 'p', mode: 'code', request: `Task ${index}` });
      send(run, 'run.created');
      await run.close(false);
    }
    const all = await listRunRecords(() => false, Number.POSITIVE_INFINITY);
    expect(all).toHaveLength(305);
    expect(all.some((run) => run.sessionId === 'oldest')).toBe(true);
    expect(await readdir(path.join(dir, '_runs'))).toHaveLength(305);
  });
});

it('copies a finished run onto another conversation', async () => {
  const run = recorder('run:from');
  send(run, 'run.created');
  send(run, 'run.completed', { status: 'verified' });
  await run.close(false);
  const saved = (await readRunRecord('run:from', () => false))!;
  await copyRunRecord(saved, 'run:copy', 's-fork');
  expect(await readRunRecord('run:copy', () => false)).toMatchObject({ runId: 'run:copy', sessionId: 's-fork', title: saved.title, state: 'done' });
  expect(await readRunRecord('run:from', () => false)).toMatchObject({ runId: 'run:from', sessionId: 's' });
});

it('records that a run worked in its conversation\'s own copy', async () => {
  const run = new RunRecorder({ runId: 'run:copy', sessionId: 's', projectRoot: '/p', projectName: 'p', mode: 'code', request: 'Try it', ownCopy: true });
  await run.close(false);
  expect((await listRunRecords(() => false, Number.POSITIVE_INFINITY)).find((item) => item.runId === 'run:copy')?.ownCopy).toBe(true);
});
