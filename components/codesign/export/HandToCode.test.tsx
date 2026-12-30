import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HandToCode } from './HandToCode';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: nav.push }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('codoptic:recent-folders', JSON.stringify([{ path: '/Users/me/Projects/shop', openedAt: 1 }]));
  host = document.createElement('div');
  document.body.appendChild(host);
  nav.push.mockClear();
});
afterEach(() => {
  host.remove();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

it('packs the design, lists the recent projects, and shows the words before anything is sent', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ stamp: '20270101T000000Z', files: ['BRIEF.md'], brief: 'b' })));
  const root = createRoot(host);
  await act(async () => root.render(<HandToCode designId="abc" title="Shop" onClose={() => undefined} />));
  await flush();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.body.textContent).toContain('shop');
  const words = document.querySelector('textarea') as HTMLTextAreaElement;
  expect(words.value).toContain('codesign-handoff/abc/20270101T000000Z/BRIEF.md');
  expect(button('Send to Code')?.disabled).toBe(false);
  await act(async () => root.unmount());
});

it('writes the package, keeps the request for Code Space, and opens it', async () => {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
    JSON.parse(String(init?.body)).projectDir
      ? Response.json({ target: '/Users/me/Projects/shop/codesign-handoff/abc/S', files: 4 })
      : Response.json({ stamp: 'S', files: ['BRIEF.md'], brief: 'b' }));
  vi.stubGlobal('fetch', fetchMock);
  const root = createRoot(host);
  await act(async () => root.render(<HandToCode designId="abc" title="Shop" onClose={() => undefined} />));
  await flush();
  await act(async () => button('Send to Code')?.click());
  await flush();
  expect(document.body.textContent).toContain('Wrote 4 files to /Users/me/Projects/shop/codesign-handoff/abc/S');
  const pending = JSON.parse(localStorage.getItem('codoptic:pending-request') ?? 'null');
  expect(pending.projectPath).toBe('/Users/me/Projects/shop');
  expect(pending.request).toContain('BRIEF.md');
  expect(nav.push).toHaveBeenCalledWith('/code-space');
  await act(async () => root.unmount());
});

it('says plainly when packing fails, and offers to try again', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'There is no such design.' }, { status: 404 })));
  const root = createRoot(host);
  await act(async () => root.render(<HandToCode designId="gone" title="Gone" onClose={() => undefined} />));
  await flush();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('There is no such design.');
  expect(button('Try again')).toBeDefined();
  await act(async () => root.unmount());
});
