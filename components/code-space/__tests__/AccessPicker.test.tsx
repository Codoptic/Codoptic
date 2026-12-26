import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccessPicker } from '../AccessPicker';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
let server = { full: false, possible: true, changedAt: 0 };
const posted: boolean[] = [];
beforeEach(() => {
  server = { full: false, possible: true, changedAt: 0 };
  posted.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const { full } = JSON.parse(String(init.body)) as { full: boolean };
      posted.push(full);
      server = { ...server, full, changedAt: 1 };
    }
    return new Response(JSON.stringify(server));
  }));
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const show = async (policy: 'auto' | 'manual', onPolicy = vi.fn()) => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<AccessPicker policy={policy} locked={false} onPolicy={onPolicy} />));
  return onPolicy;
};
const press = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); await new Promise((done) => setTimeout(done, 0)); });
const chip = () => document.querySelector('button[aria-label^="Permissions:"]');
const choices = () => Array.from(document.querySelectorAll('[role^="menuitem"]'));
const pick = async (label: string) => { await press(chip()); await press(choices().find((item) => item.textContent?.startsWith(label))); };
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((item) => item.textContent === label);

it('explains Full access once, then it is a plain choice, and any other choice turns it off', async () => {
  const onPolicy = await show('auto');
  await pick('Full access');
  expect(posted).toEqual([]);
  await press(button('Turn on'));
  expect(chip()?.getAttribute('aria-label')).toBe('Permissions: Full access');
  expect(posted).toEqual([true]);
  await pick('Review each change');
  expect(chip()?.getAttribute('aria-label')).toBe('Permissions: Ask for risky steps');
  expect(posted).toEqual([true, false]);
  expect(onPolicy).toHaveBeenCalledWith('manual');
  await pick('Full access');
  expect(posted).toEqual([true, false, true]);
  expect(button('Turn on')).toBeUndefined();
});

it('does not offer it where whoever set the Mac up limited it', async () => {
  server.possible = false;
  await show('manual');
  await press(chip());
  expect(choices()).toHaveLength(2);
});
