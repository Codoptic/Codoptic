import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CodesignHome } from './CodesignHome';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => '/codesign', useRouter: () => ({ push: nav.push }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return new Response(JSON.stringify({ design: { id: 'abcdef0123456789' } }), { status: 201 });
    return new Response(JSON.stringify({ designs: [] }), { status: 200 });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  nav.push.mockClear();
});

it('shows the Design heading, an empty state and a New button that is ready to use', async () => {
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => root.render(<CodesignHome />));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(box.querySelector('h1')?.textContent).toBe('Design');
  expect(box.textContent).toContain('No designs yet');
  const newButton = [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('New design'));
  expect(newButton?.disabled).toBe(false);
  await act(async () => root.unmount());
});

it('creates a design of the chosen kind and opens it', async () => {
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => root.render(<CodesignHome />));
  const newButton = [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('New design')) as HTMLButtonElement;
  await act(async () => newButton.click());
  const create = [...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Create') as HTMLButtonElement;
  await act(async () => create.click());
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(nav.push).toHaveBeenCalledWith('/codesign/abcdef0123456789');
  await act(async () => root.unmount());
});
