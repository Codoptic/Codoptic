import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConflictSheet } from '../project/ConflictSheet';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const labels = { ours: 'main', theirs: 'feature' };
const file = { path: 'a.ts', kind: 'text', conflicts: 1, hash: 'h1', labels, blocks: [{ ours: 'x', base: null, theirs: 'y' }], tooLarge: false };
const open = { ok: true, operation: 'merge', labels, files: [file] };
const after = { ok: true, operation: 'merge', labels, files: [] };

let root: Root;
let host: HTMLDivElement;
let posted: Array<{ action: string }> = [];
let replies: (action: string) => Promise<unknown>;
let failRead: boolean;

beforeEach(() => {
  posted = [];
  failRead = false;
  replies = async () => open;
  vi.stubGlobal('confirm', vi.fn(() => false));
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { request: { action: string } };
    posted.push(body.request);
    if (failRead && body.request.action === 'state') return new Response('oops', { status: 500 });
    return new Response(JSON.stringify(await replies(body.request.action)), { status: 200, headers: { 'content-type': 'application/json' } });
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

const typeInto = (element: HTMLTextAreaElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
});
const button = (name: string) => [...document.body.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === name) as HTMLButtonElement | undefined;
const press = (name: string) => act(async () => { button(name)?.click(); });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const renderSheet = async (onClose = vi.fn()) => {
  await act(async () => root.render(<ConflictSheet projectId="p1" onClose={onClose} onDone={() => {}} />));
  await settle();
  return onClose;
};

it('says the conflicts could not be read and offers Try again', async () => {
  failRead = true;
  await renderSheet();
  expect(document.body.textContent).toContain('Your Mac did not answer clearly.');
  expect(document.body.textContent).not.toContain('Reading the conflicts');
  failRead = false;
  await press('Try again');
  await settle();
  expect(document.body.querySelector('select')?.textContent).toContain('a.ts');
});

it('asks before cancelling the merge once a file has been saved, and says it will be undone', async () => {
  replies = async (action) => (action === 'save' ? after : open);
  await renderSheet();
  await press('Theirs for whole file');
  await settle();
  const confirm = window.confirm as unknown as ReturnType<typeof vi.fn>;
  await press('Cancel the merge');
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/undone/));
  expect(posted.some((entry) => entry.action === 'cancel')).toBe(false);
});

it('cancels in one tap when nothing has been saved', async () => {
  await renderSheet();
  await press('Cancel the merge');
  expect(window.confirm).not.toHaveBeenCalled();
  expect(posted.some((entry) => entry.action === 'cancel')).toBe(true);
});

it('asks before closing while a hand edit is unsaved', async () => {
  const onClose = await renderSheet();
  await press('Edit by hand');
  await act(async () => typeInto(document.querySelector('textarea')!, 'my own text'));
  await press('Close');
  expect(onClose).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Discard what you typed?');
  await press('Keep editing');
  expect(document.querySelector('textarea')).toBeTruthy();
  await press('Close');
  await press('Discard');
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('closes at once when the hand edit has not been changed', async () => {
  const onClose = await renderSheet();
  await press('Edit by hand');
  await press('Close');
  expect(onClose).toHaveBeenCalledTimes(1);
});
