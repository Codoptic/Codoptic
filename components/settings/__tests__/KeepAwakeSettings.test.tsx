import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeepAwakeSettings } from '../KeepAwakeSettings';
import { SETTINGS_SECTIONS, sectionFromHash } from '../SettingsPage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function render(fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<KeepAwakeSettings />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return container;
}

const radio = (el: HTMLElement, name: string) => Array.from(el.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find((item) => item.textContent === name)!;

describe('KeepAwakeSettings', () => {
  it('shows the saved choice, whether the Mac is held awake now, and what the lid and screen still do', async () => {
    const el = await render(vi.fn(async () => json({ mode: 'always', holding: true })));
    expect(radio(el, 'Always').getAttribute('aria-checked')).toBe('true');
    expect(radio(el, 'Only on mains power').getAttribute('aria-checked')).toBe('false');
    expect(el.textContent).toContain('Holding this Mac awake now.');
    expect(el.textContent).toContain('The screen still turns off, and closing the lid still puts the Mac to sleep.');
  });

  it('saves the choice and shows the new state', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'POST' ? json({ mode: 'off', holding: false }) : json({ mode: 'always', holding: true })));
    const el = await render(fetchMock);
    await act(async () => radio(el, 'Off').click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const post = fetchMock.mock.calls.find((call) => call[1]?.method === 'POST')!;
    expect(post[0]).toBe('/api/settings/keep-awake');
    expect(JSON.parse(String(post[1]?.body))).toEqual({ mode: 'off' });
    expect(radio(el, 'Off').getAttribute('aria-checked')).toBe('true');
    expect(el.textContent).toContain('Not holding this Mac awake now.');
  });

  it('shows an error and goes back to the saved choice when saving fails', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'POST' ? json({ error: 'no' }, 500) : json({ mode: 'always', holding: true })));
    const el = await render(fetchMock);
    await act(async () => radio(el, 'Off').click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Could not save this setting. Try again.');
    expect(radio(el, 'Always').getAttribute('aria-checked')).toBe('true');
  });

  it('is a section of the settings page', () => {
    expect(SETTINGS_SECTIONS).toContain('awake');
    expect(sectionFromHash('#awake')).toBe('awake');
  });
});
