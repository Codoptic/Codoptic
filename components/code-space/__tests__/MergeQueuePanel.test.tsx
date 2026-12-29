import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MergeQueuePanel } from '../MergeQueuePanel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root;
let host: HTMLDivElement;
let endRun: (reply: unknown) => void = () => undefined;
const asked: string[] = [];
const item = (id: string) => ({ id, sessionId: id, title: `Copy ${id}`, branch: `codoptic/${id}`, status: 'waiting' });
const queue = { paused: false, items: [item('one'), item('two')] };
const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(async () => {
  // A merge tells the other pane a moment after it starts. Held timers keep that from reaching the next test.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  asked.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    asked.push(action);
    if (action === 'run') return answer(await new Promise((resolve) => { endRun = resolve; }));
    return answer({ ok: true, queue: action === 'pause' ? { ...queue, paused: true } : queue });
  }));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<MergeQueuePanel projectRoot="/work/alpha" />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string) => [...host.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') ?? node.textContent) === name)!;
const off = (name: string) => button(name).disabled || button(name).getAttribute('aria-disabled') === 'true';
const press = (name: string) => act(async () => { button(name).click(); });

it('can be paused, and a copy taken out, while a merge is going on, but starts no second merge', async () => {
  await press('Merge all that pass');
  expect(off('Merge next')).toBe(true);
  expect(off('Pause the queue')).toBe(false);
  expect(off('Remove from the queue')).toBe(false);
  await press('Pause the queue');
  expect(asked).toContain('pause');
  // Answering the pause does not make the merge look finished.
  expect(off('Merge next')).toBe(true);
  await act(async () => endRun({ ok: true, queue, merged: ['one'], held: [] }));
  expect(off('Merge next')).toBe(false);
});

it('says what one merge did', async () => {
  await press('Merge next');
  await act(async () => endRun({ ok: true, queue, merged: ['one'], held: [] }));
  expect(host.textContent).toContain('1 merged, 0 held.');
});

it('says why the queue waits when nothing could be merged', async () => {
  await press('Merge next');
  const waitingFor = 'Your project folder has uncommitted changes in a.js.';
  await act(async () => endRun({ ok: true, queue: { ...queue, waitingFor }, merged: [], held: [], waitingFor }));
  expect(host.textContent).toContain(`The queue waits. ${waitingFor}`);
  expect(host.textContent).toContain('Nothing was merged.');
  expect(host.textContent).not.toContain('0 merged');
});

it('reads the queue again when another panel changed it, and not for its own change', async () => {
  const lists = () => asked.filter((action) => action === 'list').length;
  const before = lists();
  await press('Pause the queue');
  expect(lists()).toBe(before);
  await act(async () => { window.dispatchEvent(new Event('codoptic-merge-queue-changed')); });
  expect(lists()).toBe(before + 1);
});
