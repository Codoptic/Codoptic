import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BudgetSettings } from '../BudgetSettings';
import { SETTINGS_SECTIONS, sectionFromHash } from '../SettingsPage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const OFF = { settings: { on: false, standard: {}, models: {}, agents: {} }, prices: {}, uses: [] };
const ON = { settings: { on: true, standard: { day: 5_000_000_000, week: 10_000_000_000, month: 100_000_000_000 }, models: {}, agents: {} }, prices: {}, uses: [] };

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
    root?.render(<BudgetSettings />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return container;
}

/** Types into a React field the way a person does: the native setter, then an input event. */
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const field = (el: HTMLElement, label: string) => {
  const wrapper = Array.from(el.querySelectorAll('label')).find((item) => item.textContent?.startsWith(label));
  return wrapper?.querySelector('input') as HTMLInputElement | null;
};

describe('BudgetSettings', () => {
  it('is off by default and shows no limits to fill in', async () => {
    const el = await render(vi.fn(async () => json(OFF)));
    const toggle = el.querySelector<HTMLInputElement>('input[role="switch"]');
    expect(toggle?.checked).toBe(false);
    expect(el.textContent).toContain('Limit tokens');
    expect(el.textContent).not.toContain('Every model');
  });

  it('turning it on fills the standard limits in as 5B, 10B and 100B, and saving sends them', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'POST' ? json(ON) : json(OFF)));
    const el = await render(fetchMock);
    act(() => el.querySelector<HTMLInputElement>('input[role="switch"]')!.click());
    expect(field(el, 'Day limit')?.value).toBe('5B');
    expect(field(el, 'Week limit')?.value).toBe('10B');
    expect(field(el, 'Month limit')?.value).toBe('100B');
    const save = Array.from(el.querySelectorAll('button')).find((button) => button.textContent?.includes('Save limits'))!;
    await act(async () => save.click());
    const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toMatchObject({ settings: { on: true, standard: { day: 5_000_000_000 } } });
  });

  it('reads figures typed as 250M and says so when a figure is not a number of tokens', async () => {
    const el = await render(vi.fn(async () => json(ON)));
    const day = field(el, 'Day limit')!;
    type(day, '250M');
    expect(day.getAttribute('aria-invalid')).toBeNull();
    type(day, 'a lot');
    expect(day.getAttribute('aria-invalid')).toBe('true');
  });

  it('asks before it forgets usage, and only then sends the date', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => (url.includes('/forget') ? json({ removed: 4 }) : json(OFF)));
    const el = await render(fetchMock);
    type(el.querySelector<HTMLInputElement>('input[type="date"]')!, '2026-06-01');
    const forget = Array.from(el.querySelectorAll('button')).find((button) => button.textContent?.includes('Forget usage before'))!;
    act(() => forget.click());
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/forget'))).toBe(false);
    expect(document.body.textContent).toContain('cannot be undone');
    const confirm = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Forget')!;
    await act(async () => confirm.click());
    const call = fetchMock.mock.calls.find((args) => String(args[0]).includes('/forget'));
    expect(JSON.parse(String((call?.[1] as RequestInit | undefined)?.body))).toEqual({ before: '2026-06-01' });
  });

  it('is one of the Settings sections, reached by its own hash', () => {
    expect(SETTINGS_SECTIONS).toContain('budgets');
    expect(sectionFromHash('#budgets')).toBe('budgets');
  });

  it('puts Save price on an icon and keeps Forget usage before as words', async () => {
    const el = await render(vi.fn(async () => json(OFF)));
    const save = Array.from(el.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Save price' || button.textContent?.trim() === 'Save price');
    expect(save).toBeTruthy();
    expect(save?.getAttribute('aria-label')).toBe('Save price');
    expect(save?.textContent?.trim()).toBe('');
    expect(el.textContent).toContain('Forget usage before');
  });
});
