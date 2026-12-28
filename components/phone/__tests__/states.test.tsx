import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeView, NeedView } from '@/lib/remote/types';
import { Away, useAway } from '../Away';
import { Waiting } from '../parts';
import { Sessions } from '../Sessions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const SEEN = 'codoptic:phone-seen';

describe('states that say what happened and offer a way out', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    localStorage.clear();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); });

  it('a first load that never arrives says so after a while, and offers to try again', async () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    act(() => root.render(<Waiting onRetry={retry} what="The list" />));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => vi.advanceTimersByTime(15_000));
    expect(host.textContent).toContain('The list has not arrived');
    const again = [...host.querySelectorAll('button')].find((node) => node.getAttribute('aria-label') === 'Try again' || node.textContent === 'Try again')!;
    act(() => again.click());
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('news is marked seen only once it has arrived', async () => {
    localStorage.setItem(SEEN, '1000');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    const Probe = () => { useAway(); return null; };
    await act(async () => root.render(<Probe />));
    await act(async () => undefined);
    expect(localStorage.getItem(SEEN)).toBe('1000');
  });

  it('news that arrives is shown and then marked seen from the time it was asked for', async () => {
    localStorage.setItem(SEEN, '1000');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ lines: [{ runId: 'r', at: 5, tone: 'good', text: 'Fixed the login.' }] })));
    let lines: unknown[] = [];
    const Probe = () => { lines = useAway().lines; return null; };
    await act(async () => root.render(<Probe />));
    await act(async () => undefined);
    expect(lines).toHaveLength(1);
    expect(Number(localStorage.getItem(SEEN))).toBeGreaterThan(1000);
  });

  it('an approval with a time limit shows the time left on its card in the list', () => {
    const need: NeedView = { id: 'n', kind: 'approval', runId: 'r', project: 'p', task: 'Fix login', since: Date.now(), expiresAt: Date.now() + 90_000, message: { headline: 'Write a file', project: 'p', task: 'Fix login', choices: [], urgent: false } as never };
    const home = { now: Date.now(), paused: false, access: { full: false, possible: true }, needs: [need], sessions: [], runs: [], today: { runs: 0, turns: 0, tokens: 0, usd: 0 } } as HomeView;
    act(() => root.render(<Sessions home={home} onNeed={() => {}} onOpen={() => {}} onNew={() => {}} />));
    expect(host.textContent).toMatch(/Declined by itself in 1:(29|30) if nobody answers/);
  });

  it('Away with nothing new shows nothing', () => {
    act(() => root.render(<Away lines={[]} onDismiss={() => {}} onRun={() => {}} />));
    expect(host.textContent).toBe('');
  });
});
