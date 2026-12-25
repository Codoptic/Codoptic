import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduledRuns } from '../ScheduledRuns';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const PROJECT = { id: 'p1', name: 'Demo', rootPath: '/Users/someone/Demo' };
const SCHEDULE = {
  id: 'sch-1',
  projectRoot: PROJECT.rootPath,
  projectName: 'Demo',
  name: 'Nightly tests',
  prompt: 'Run the tests',
  mode: 'code',
  autonomy: 'auto_safe_tools',
  providerId: 'freerouter',
  model: '',
  timing: { kind: 'daily', time: '09:00' },
  onlyWhenChanged: true,
  catchUp: false,
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
  anchorAt: 1,
  nextRunAt: Date.now() + 3_600_000,
  lastResult: 'skipped',
  lastMessage: 'The last run was still going, so this time was skipped.',
  running: false,
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let calls: Array<{ url: string; method: string; body: unknown }> = [];
let listResponse: unknown[] = [SCHEDULE];
let createStatus = 201;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  calls = [];
  listResponse = [SCHEDULE];
  createStatus = 201;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'GET') return json({ schedules: listResponse });
      if (method === 'POST' && String(url).endsWith('/run')) return json({ ok: true }, 202);
      if (method === 'POST') return createStatus === 201 ? json({ schedule: SCHEDULE }, 201) : json({ error: 'Pick a later time.' }, 400);
      return json({ ok: true });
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
  await act(async () => {
    root?.render(<ScheduledRuns projects={[PROJECT]} />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return container;
}

const button = (label: string) => Array.from(container?.querySelectorAll('button') ?? []).find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label);
const text = () => container?.textContent ?? '';

async function setField(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

describe('the Scheduled runs section', () => {
  it('says that runs happen only while Codoptic is running on this Mac', async () => {
    await render();
    expect(text()).toMatch(/start on their own only while Codoptic is running on this Mac/);
  });

  it('lists a schedule with its timing, next run and last result', async () => {
    await render();
    expect(text()).toContain('Nightly tests');
    expect(text()).toContain('Every day at 09:00');
    expect(text()).toContain('Next run:');
    expect(text()).toContain('Skipped');
    expect(text()).toContain('The last run was still going, so this time was skipped.');
  });

  it('says when there is no list yet', async () => {
    listResponse = [];
    await render();
    expect(text()).toContain('No schedules yet.');
  });

  it('starts a schedule now through the run route', async () => {
    await render();
    await act(async () => button('Run now')?.click());
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/code-space/schedules/sch-1/run'))).toBe(true);
  });

  it('shows the full access warning when full access is chosen in the form', async () => {
    await render();
    await act(async () => button('New schedule')?.click());
    expect(text()).not.toMatch(/nobody will be watching this run/);
    const autonomy = Array.from(container?.querySelectorAll('select') ?? []).find((select) => select.querySelector('option[value="full_access_local"]')) as HTMLSelectElement;
    await setField(autonomy, 'full_access_local');
    expect(text()).toMatch(/nobody will be watching this run/);
  });

  it('asks for a name and a prompt before it sends anything', async () => {
    await render();
    await act(async () => button('New schedule')?.click());
    const form = container?.querySelector('form[aria-label="New schedule"]') as HTMLFormElement;
    await act(async () => form.requestSubmit());
    expect(text()).toContain('Give the schedule a name.');
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('sends the schedule without any API key, and shows the server reason when it is refused', async () => {
    createStatus = 400;
    await render();
    await act(async () => button('New schedule')?.click());
    // The name is the form's first text box.
    const name = container?.querySelector('form[aria-label="New schedule"] input') as HTMLInputElement;
    await setField(name, 'Morning check');
    const textarea = container?.querySelector('form[aria-label="New schedule"] textarea') as HTMLTextAreaElement;
    await setField(textarea, 'Run the tests');
    const form = container?.querySelector('form[aria-label="New schedule"]') as HTMLFormElement;
    await act(async () => form.requestSubmit());
    const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/code-space/schedules'));
    expect(post).toBeDefined();
    expect(JSON.stringify(post?.body)).not.toMatch(/apiKey|endpoint/);
    expect(post?.body).toMatchObject({ name: 'Morning check', projectRoot: PROJECT.rootPath, timing: { kind: 'daily' } });
    expect(text()).toContain('Pick a later time.');
  });
});
