import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MergeQueuePanel } from '../MergeQueuePanel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const item = (id: string) => ({ id, sessionId: id, title: `Copy ${id}`, branch: `codoptic/${id}`, status: 'waiting' });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let root: Root;
let host: HTMLDivElement;
let answerList: () => Promise<Response>;
let answerRun: () => Promise<Response>;

beforeEach(() => {
  answerList = async () => json({ ok: true, queue: { paused: false, items: [item('one')] } });
  answerRun = async () => json({ ok: true, queue: { paused: false, items: [item('one')] } });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    return action === 'run' ? answerRun() : answerList();
  }));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = (name: string) => [...host.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === name) as HTMLButtonElement | undefined;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

it('shows nothing when the queue cannot be read and nothing was ever queued in this conversation', async () => {
  answerList = async () => json({ ok: false, reason: 'That project folder does not exist on this Mac.' }, 400);
  await act(async () => root.render(<MergeQueuePanel projectRoot="/work/alpha" />));
  await settle();
  expect(host.querySelector('[aria-label="Merge queue"]')).toBeNull();
  expect(host.innerHTML).toBe('');
});

it('says the queue could not be read, with Try again, once a queue has been seen', async () => {
  await act(async () => root.render(<MergeQueuePanel projectRoot="/work/alpha" />));
  await settle();
  expect(host.textContent).toContain('Copy one');
  answerList = async () => json({ ok: false, reason: 'That project folder does not exist on this Mac.' }, 400);
  act(() => { window.dispatchEvent(new CustomEvent('codoptic-merge-queue-changed', { detail: 'elsewhere' })); });
  await settle();
  expect(host.querySelector('[aria-label="Merge queue"]')).toBeTruthy();
  expect(host.textContent).toContain('The queue could not be read.');
  answerList = async () => json({ ok: true, queue: { paused: false, items: [item('two')] } });
  act(() => { button('Try again')?.click(); });
  await settle();
  expect(host.textContent).toContain('Copy two');
  expect(host.textContent).not.toContain('could not be read');
});

it('shows nothing when there is truly no queue', async () => {
  answerList = async () => json({ ok: true, queue: { paused: false, items: [] } });
  await act(async () => root.render(<MergeQueuePanel projectRoot="/work/alpha" />));
  await settle();
  expect(host.innerHTML).toBe('');
});

it('does not say nothing was changed when a merge gets no answer', async () => {
  await act(async () => root.render(<MergeQueuePanel projectRoot="/work/alpha" />));
  await settle();
  answerRun = () => Promise.reject(new TypeError('Failed to fetch'));
  act(() => { button('Merge next')?.click(); });
  await settle();
  expect(host.textContent).not.toContain('Nothing was changed');
  expect(host.textContent).toContain('may still be merging');
});
