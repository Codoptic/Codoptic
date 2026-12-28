import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RunView } from '@/lib/remote/types';
import { markSeen, seenUntil } from '../RunRecap';
import { SessionMenu } from '../SessionMenu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const run = (change: Partial<RunView> = {}): RunView => ({
  runId: 'r1', sessionId: 's1', project: 'shop', projectId: 'abcdabcdabcdabcd', title: 'Fix login', mode: 'code', state: 'done', startedAt: 1, updatedAt: 50, turns: 1, tokens: 1, live: false, canSay: true, ...change,
});

let root: Root;
let host: HTMLDivElement;
let calls: Array<Record<string, unknown>>;
beforeEach(() => {
  localStorage.clear();
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/api/phone/projects')) return Response.json({ projects: [{ id: 'abcdabcdabcdabcd', name: 'shop', folder: 'shop' }, { id: 'eeeeeeeeeeeeeeee', name: 'other', folder: 'other' }] });
    calls.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, said: 'Done.', runId: 'r-fork' });
  }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const show = (item = run()) => act(() => root.render(<SessionMenu run={item} live onProject={vi.fn()} onShare={vi.fn()} onAside={vi.fn()} onClose={vi.fn()} onSaid={vi.fn()} onGone={vi.fn()} />));
const button = (label: string) => [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === label) ?? null;

it('forks the conversation without sending a folder path', async () => {
  show();
  await act(async () => button('Fork')!.click());
  expect(calls[0]).toMatchObject({ do: 'fork', runId: 'r1' });
  expect(JSON.stringify(calls[0])).not.toMatch(/\//);
});

it('moves the conversation by project id', async () => {
  show();
  await act(async () => button('Move to another project')!.click());
  await act(async () => { await vi.waitFor(() => expect(button('other')).toBeTruthy()); });
  await act(async () => button('other')!.click());
  expect(calls[0]).toMatchObject({ do: 'move', sessionId: 's1', project: 'eeeeeeeeeeeeeeee' });
});

it('marks a looked-at session unread on this phone', async () => {
  markSeen('r1', 50);
  const gone = vi.fn();
  act(() => root.render(<SessionMenu run={run()} live onProject={vi.fn()} onShare={vi.fn()} onAside={vi.fn()} onClose={vi.fn()} onSaid={vi.fn()} onGone={gone} />));
  await act(async () => button('Mark as unread')!.click());
  expect(seenUntil('r1')).toBe(0);
  expect(gone).toHaveBeenCalled();
});
