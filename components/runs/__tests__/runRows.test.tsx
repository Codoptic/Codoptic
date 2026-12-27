import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardRun } from '../runsApi';
import { ago, byConversation, matchesQuery, shortModel } from '../runsView';
import { needsStopAsk } from '@/components/shared/stopRule';

const stopRun = vi.fn(async () => ({ ok: true as const, value: {} }));
vi.mock('../runsApi', async (importOriginal) => ({ ...(await importOriginal<object>()), stopRun: (...args: unknown[]) => stopRun(...(args as [])) }));

// Imported after the mock so RunList takes the stub.
const { RunGroup } = await import('../RunList');

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = new Date(2026, 11, 27, 15, 0).getTime();
const MIN = 60_000;

function run(patch: Partial<BoardRun>): BoardRun {
  return {
    runId: 'r',
    sessionId: 'c1',
    projectRoot: '/p',
    projectName: 'fretboard',
    name: 'fb-gaps',
    title: 'GAPS FILLING:',
    mode: 'code',
    state: 'done',
    startedAt: NOW - 10 * MIN,
    updatedAt: NOW - 5 * MIN,
    endedAt: NOW - 5 * MIN,
    model: 'private/nvidia/nemotron-3.5-super-120b-a12b',
    tokens: 20_200_000,
    turns: 123,
    live: false,
    approvals: [],
    ...patch,
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(runs: BoardRun[]) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(<RunGroup title="Working now" runs={runs} now={NOW} busy={null} act={(_key, action) => void action()} />);
  });
  return container;
}

beforeEach(() => stopRun.mockClear());
afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('how a run is named and folded on the Runs page', () => {
  it('groups runs by conversation, newest first', () => {
    const groups = byConversation([run({ runId: 'old', startedAt: NOW - 3 * 60 * MIN }), run({ runId: 'other', sessionId: 'c2', startedAt: NOW - MIN }), run({ runId: 'new', startedAt: NOW - MIN })]);
    expect(groups.map((group) => group.map((item) => item.runId))).toEqual([['new', 'old'], ['other']]);
  });

  it('shows the conversation name, the request on a second line, and folds the older runs of the conversation', () => {
    const el = render([run({ runId: 'new' }), run({ runId: 'old', startedAt: NOW - 60 * MIN, endedAt: NOW - 50 * MIN })]);
    expect(el.textContent).toContain('fb-gaps');
    expect(el.textContent).toContain('GAPS FILLING:');
    expect(el.textContent).toContain('1 earlier run of this conversation');
  });

  it('keeps the request off the second line when it is the same as the name', () => {
    const el = render([run({ name: 'GAPS FILLING:', title: 'GAPS FILLING:' })]);
    expect(el.textContent?.split('GAPS FILLING:').length).toBe(2);
  });

  it('puts the model, turns and tokens behind a disclosure, with only the last part of the model name', () => {
    const el = render([run({})]);
    const details = el.querySelector('details');
    expect(details?.textContent).toContain('nemotron-3.5-super-120b-a12b');
    expect(details?.textContent).toContain('123 turns');
    expect(details?.textContent).not.toContain('private/nvidia');
    expect(el.querySelector('p')?.textContent).not.toContain('tokens');
  });

  it('asks before stopping a run that has worked for a while, and stops a young one at once', () => {
    const el = render([run({ live: true, startedAt: NOW - 10 * MIN, endedAt: undefined })]);
    act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Stop run"]')?.click());
    expect(stopRun).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Stop this run?');
  });

  it('stops a run under two minutes old without asking', () => {
    const el = render([run({ live: true, startedAt: NOW - 30_000, endedAt: undefined })]);
    act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Stop run"]')?.click());
    expect(stopRun).toHaveBeenCalledTimes(1);
  });

  it('matches a search on the conversation name, not only the request', () => {
    expect(matchesQuery(run({}), 'fb-gaps')).toBe(true);
    expect(matchesQuery(run({}), 'nothing like this')).toBe(false);
  });

  it('says how long ago in words, and shortens a model name to its last part', () => {
    expect(ago(NOW - 20 * MIN, NOW)).toBe('20 min ago');
    expect(ago(NOW - 26 * 60 * MIN, NOW)).toBe('1 day ago');
    expect(shortModel('nvidia/nemotron-3.5-super-120b-a12b')).toBe('nemotron-3.5-super-120b-a12b');
    expect(needsStopAsk(NOW - 119_000, NOW)).toBe(false);
    expect(needsStopAsk(NOW - 121_000, NOW)).toBe(true);
  });
});
