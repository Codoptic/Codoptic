import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HomeView, SessionView } from '@/lib/remote/types';
import { markSeen } from '../RunRecap';
import { groups, isNew, Sessions } from '../Sessions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = new Date(2026, 11, 27, 11).getTime();
const HOUR = 3_600_000;
const session = (title: string, change: Partial<SessionView> = {}): SessionView => ({ sessionId: `s-${title}`, runId: `r-${title}`, title, project: 'fretboard', state: 'done', live: false, updatedAt: NOW - HOUR, ...change });
const home = (sessions: SessionView[]): HomeView => ({ now: NOW, paused: false, access: { full: true, possible: true }, needs: [], sessions, runs: [], today: { runs: 0, turns: 0, tokens: 0, usd: 0 } });

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { host = document.body.appendChild(document.createElement('div')); root = createRoot(host); localStorage.clear(); vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

it('puts what works first, then what happened today, yesterday and before', () => {
  const list = [session('a'), session('b', { live: true, state: 'working', updatedAt: NOW - 50 * HOUR }), session('c', { updatedAt: NOW - 12 * HOUR }), session('d', { updatedAt: NOW - 80 * HOUR })];
  expect(groups(list, NOW).map((group) => [group.name, group.sessions.map((item) => item.title)])).toEqual([['Working', ['b']], ['Today', ['a']], ['Yesterday', ['c']], ['Earlier', ['d']]]);
});

it('marks a session new only when it ended after this phone last had it open', () => {
  const done = session('a');
  expect(isNew(done, NOW - 2 * HOUR)).toBe(true);
  expect(isNew(done, NOW)).toBe(false);
  markSeen(done.runId, done.updatedAt);
  expect(isNew(done, NOW - 2 * HOUR)).toBe(false);
  expect(isNew(session('b', { live: true }), 0)).toBe(false);
});

it('marking a session unread makes it new again', async () => {
  const { markUnread } = await import('../RunRecap');
  const done = session('a');
  markSeen(done.runId, done.updatedAt);
  expect(isNew(done, NOW - 2 * HOUR)).toBe(false);
  markUnread(done.runId);
  expect(isNew(done, NOW - 2 * HOUR)).toBe(true);
});

it('opens a session by its name and finds one by name or project', () => {
  const open = vi.fn();
  const list = [session('fb-gaps'), session('player', { project: 'dls' }), ...Array.from({ length: 7 }, (_, index) => session(`other ${index}`))];
  act(() => root.render(<Sessions home={home(list)} onNeed={vi.fn()} onOpen={open} onNew={vi.fn()} />));
  act(() => [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('fb-gaps'))!.click());
  expect(open).toHaveBeenCalledWith(list[0]);
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'dls');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.textContent).toContain('player');
  expect(host.textContent).not.toContain('fb-gaps');
});
