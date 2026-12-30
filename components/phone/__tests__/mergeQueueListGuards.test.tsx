import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MergeQueueList } from '../project/MergeQueueList';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const item = (id: string, status: string) => ({ id, sessionId: id, title: `Copy ${id}`, branch: `codoptic/${id}`, status, hold: null });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let root: Root;
let host: HTMLDivElement;
let getAnswer: () => Promise<Response>;
let postAnswer: () => Promise<Response>;

beforeEach(() => {
  getAnswer = async () => json({ ok: true, queue: { paused: false, items: [item('one', 'running'), item('two', 'waiting')] } });
  postAnswer = async () => json({ ok: true, queue: { paused: false, items: [item('one', 'running'), item('two', 'waiting')] }, merged: [], held: [] });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'POST' ? postAnswer() : getAnswer())));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = (name: string) => [...host.querySelectorAll('button')].find((node) => node.textContent?.trim() === name) as HTMLButtonElement | undefined;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

it('keeps Stop on screen while a merge is being asked for and running', async () => {
  await act(async () => root.render(<MergeQueueList projectId="p1" />));
  await settle();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  postAnswer = async () => { await gate; return json({ ok: true, queue: { paused: false, items: [item('one', 'running'), item('two', 'waiting')] }, merged: [], held: [] }); };
  act(() => { button('Merge next')?.click(); });
  await settle();
  expect(button('Stop the check')).toBeTruthy();
  expect(button('Stop the check')?.getAttribute('aria-disabled')).not.toBe('true');
  release();
  await settle();
});

it('does not say nothing was changed when the connection drops during a merge', async () => {
  await act(async () => root.render(<MergeQueueList projectId="p1" />));
  await settle();
  postAnswer = () => Promise.reject(new TypeError('Failed to fetch'));
  act(() => { button('Merge next')?.click(); });
  await settle();
  expect(host.textContent).not.toContain('Nothing was changed');
  expect(host.textContent).toContain('may still be merging');
});

it('says the queue could not be read and offers Try again, instead of hiding the section', async () => {
  getAnswer = async () => json({ ok: false, reason: 'Your Mac did not answer.' }, 500);
  await act(async () => root.render(<MergeQueueList projectId="p1" />));
  await settle();
  expect(host.querySelector('[aria-label="Merge queue"]')).toBeTruthy();
  expect(host.textContent).toContain('The queue could not be read.');
  getAnswer = async () => json({ ok: true, queue: { paused: false, items: [item('two', 'waiting')] } });
  act(() => { button('Try again')?.click(); });
  await settle();
  expect(host.textContent).toContain('Copy two');
});

it('shows nothing when there is truly no queue', async () => {
  getAnswer = async () => json({ ok: true, queue: { paused: false, items: [] } });
  await act(async () => root.render(<MergeQueueList projectId="p1" />));
  await settle();
  expect(host.innerHTML).toBe('');
});
