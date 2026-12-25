import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduledRuns } from '../ScheduledRuns';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

// Deleting a schedule removes its history, so it asks first and names what goes. Nothing is sent until the person confirms.

const PROJECT = { id: 'p1', name: 'Demo', rootPath: '/Users/someone/Demo' };
const SCHEDULE = {
  id: 'sch-1', projectRoot: PROJECT.rootPath, projectName: 'Demo', name: 'Nightly tests', prompt: 'Run the tests', mode: 'code', autonomy: 'auto_safe_tools',
  providerId: 'freerouter', model: '', timing: { kind: 'daily', time: '09:00' }, onlyWhenChanged: true, catchUp: false, enabled: true,
  createdAt: 1, updatedAt: 1, anchorAt: 1, nextRunAt: Date.now() + 3_600_000, lastResult: 'finished', running: false,
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let calls: Array<{ url: string; method: string }> = [];

beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method });
      if (method === 'GET') return new Response(JSON.stringify({ schedules: [SCHEDULE] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  container = null;
  root = null;
  vi.unstubAllGlobals();
});

async function render() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root?.render(<ScheduledRuns projects={[PROJECT]} />));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const findButton = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label);

describe('deleting a schedule', () => {
  it('asks first, names the schedule and says the history goes, and deletes only after confirmation', async () => {
    await render();
    await act(async () => findButton('Delete Nightly tests')?.click());
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
    const message = document.querySelector('[role="dialog"]')?.textContent ?? '';
    expect(message).toContain('Nightly tests');
    expect(message).toContain('run history is removed');
    await act(async () => findButton('Delete schedule')?.click());
    expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/api/code-space/schedules/sch-1'))).toBe(true);
  });

  it('sends nothing when the person cancels', async () => {
    await render();
    await act(async () => findButton('Delete Nightly tests')?.click());
    await act(async () => findButton('Cancel')?.click());
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });
});
