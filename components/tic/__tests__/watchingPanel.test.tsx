// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WatchingPanel } from '../WatchingPanel';
import type { WatchingView } from '@/lib/tic/watching';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const view: WatchingView = {
  rules: [{ id: 'r1', folder: '/Users/x/Downloads', what: 'Tidies new files in Downloads about every 15 minutes.', stopped: false, lastRunAt: Date.parse('2026-12-31T08:00:00Z') }],
  watches: [{ id: 'w1', title: 'New invoices', what: 'Watches Downloads for new invoices', enabled: true, lastCheckedAt: null, problem: null }],
  meetingPrep: { on: true, minutesBefore: 30 },
  tidyUps: [{ runId: 'run1', at: Date.parse('2026-12-30T08:00:00Z'), status: 'applied', moved: 12, canPutBack: true, why: 'Moved 12 files.' }],
};

describe('the Watching list', () => {
  it('lists rules, watches, meeting preparation and tidy-ups in plain words, with Stop and Put it back', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const onStopRule = vi.fn();
    const onStopWatch = vi.fn();
    const onPutBack = vi.fn();
    act(() => root!.render(<WatchingPanel view={view} now={Date.parse('2026-12-31T08:30:00Z')} onStopRule={onStopRule} onStopWatch={onStopWatch} onPutBack={onPutBack} />));
    const text = container.textContent ?? '';
    expect(text).toMatch(/Tidies new files in Downloads about every 15 minutes/);
    expect(text).toMatch(/Last ran: 30 min ago/);
    expect(text).toMatch(/Watches Downloads for new invoices/);
    expect(text).toMatch(/Tic offers a short note 30 minutes before a meeting/);
    expect(text).toMatch(/Moved 12 files/);
    const stop = container.querySelector('button[aria-label="Stop keeping Downloads tidy"]') as HTMLButtonElement;
    act(() => stop.click());
    expect(onStopRule).toHaveBeenCalledWith('r1');
    const back = container.querySelector('button[aria-label^="Put back the tidy-up"]') as HTMLButtonElement;
    act(() => back.click());
    expect(onPutBack).toHaveBeenCalledWith('run1');
    const stopWatch = container.querySelector('button[aria-label="Stop watching New invoices"]') as HTMLButtonElement;
    act(() => stopWatch.click());
    expect(onStopWatch).toHaveBeenCalledWith('w1');
  });

  it('a rule that cannot run shows its problem and no Stop button', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<WatchingPanel view={{ ...view, rules: [{ id: 'r2', folder: '/Users/x/Gone', what: '', stopped: false, problem: 'The folder Gone is gone or cannot be read.' }] }} now={Date.now()} onStopRule={() => undefined} onStopWatch={() => undefined} onPutBack={() => undefined} />));
    expect(container.textContent).toMatch(/The folder Gone is gone or cannot be read/);
    expect(container.querySelector('button[aria-label^="Stop keeping Gone"]')).toBeNull();
  });
});
