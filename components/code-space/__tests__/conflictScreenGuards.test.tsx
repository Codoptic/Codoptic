import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConflictScreen } from '../ConflictScreen';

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

beforeEach(() => {
  posted = [];
  replies = async () => open;
  vi.stubGlobal('confirm', vi.fn(() => false));
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { request: { action: string } };
    posted.push(body.request);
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
const button = (name: string) => [...host.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === name) as HTMLButtonElement | undefined;
const press = (name: string) => act(async () => { button(name)?.click(); });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const renderScreen = async (onClose = vi.fn()) => {
  await act(async () => root.render(<ConflictScreen projectRoot="/work/alpha" target={{ kind: 'folder' }} title="Merge" onClose={onClose} onMerged={() => {}} />));
  await settle();
  return onClose;
};

it('says the conflicts could not be read and offers Try again', async () => {
  replies = async (action) => (action === 'state' && posted.filter((entry) => entry.action === 'state').length === 1 ? { ok: false, reason: 'Your Mac did not answer clearly.' } : open);
  await renderScreen();
  expect(host.textContent).toContain('Your Mac did not answer clearly.');
  expect(host.textContent).not.toContain('Reading the conflicts');
  await press('Try again');
  await settle();
  expect(host.querySelector('[aria-label="Conflicted files"]')?.textContent).toContain('a.ts');
});

it('asks before cancelling the merge once a file has been saved, and says it will be undone', async () => {
  replies = async (action) => (action === 'save' ? after : open);
  await renderScreen();
  await press('Use ours for the whole file');
  await settle();
  const confirm = window.confirm as unknown as ReturnType<typeof vi.fn>;
  await press('Cancel the merge');
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/undone/));
  expect(posted.some((entry) => entry.action === 'cancel')).toBe(false);
  confirm.mockReturnValue(true);
  await press('Cancel the merge');
  expect(posted.some((entry) => entry.action === 'cancel')).toBe(true);
});

it('cancels the merge in one tap when nothing has been saved', async () => {
  await renderScreen();
  const confirm = window.confirm as unknown as ReturnType<typeof vi.fn>;
  await press('Cancel the merge');
  expect(confirm).not.toHaveBeenCalled();
  expect(posted.some((entry) => entry.action === 'cancel')).toBe(true);
});

it('asks before closing while a hand edit is unsaved, and keeps it on Keep editing', async () => {
  const onClose = await renderScreen();
  await press('Edit by hand');
  await act(async () => typeInto(host.querySelector('textarea')!, 'my own text'));
  await press('Close');
  expect(onClose).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Discard what you typed?');
  await press('Keep editing');
  expect(host.querySelector('textarea')).toBeTruthy();
  await press('Close');
  await press('Discard');
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('closes at once when the hand edit has not been changed', async () => {
  const onClose = await renderScreen();
  await press('Edit by hand');
  await press('Close');
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain('Discard what you typed?');
});
