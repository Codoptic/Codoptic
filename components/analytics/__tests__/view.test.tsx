import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsView } from '../AnalyticsView';
import { buildSampleReport } from '../sample';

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

/** The sample report, narrowed to one agent when the address asks for it, as the route does. */
function answer(url: string): unknown {
  if (url.includes('/usage')) {
    const agent = new URL(url, 'http://localhost').searchParams.get('agent');
    const report = buildSampleReport({ days: 30 });
    return agent ? { ...report, agents: report.agents.filter((item) => item.agent === agent) } : report;
  }
  if (url.includes('/budgets')) return { settings: { on: false, standard: {}, models: {}, agents: {} }, uses: [] };
  return undefined;
}

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const rowButtons = () => [...container!.querySelectorAll<HTMLButtonElement>('section[aria-labelledby="who-used-what"] button')];

describe('the analytics page', () => {
  it('keeps every agent in "who used what" while one of them is shown', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const body = answer(String(url));
      return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404 });
    }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<AnalyticsView />));
    await settle();
    const before = rowButtons().length;
    expect(before).toBeGreaterThan(1);
    act(() => rowButtons()[0]!.click());
    await settle();
    expect(rowButtons()).toHaveLength(before);
    expect(rowButtons()[0]!.getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps the filters on a shared row when the window is narrow', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const body = answer(String(url));
      return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404 });
    }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<AnalyticsView />));
    await settle();
    const filters = container.querySelector('select')!.closest('div')!;
    expect(filters.className).toMatch(/grid-cols-2/);
    const agent = [...container.querySelectorAll('label')].find((label) => label.textContent?.includes('Agent'))!;
    const project = [...container.querySelectorAll('label')].find((label) => label.textContent?.includes('Project'))!;
    expect(agent.className).not.toMatch(/(?:^|\s)w-44(?:\s|$)/);
    expect(project.className).not.toMatch(/(?:^|\s)w-44(?:\s|$)/);
  });
});
