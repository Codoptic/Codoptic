import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentView } from '@/lib/agents/outside/overview';
import { AgentsSettings } from '../AgentsSettings';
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

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const view = (id: AgentView['id'], extra: Partial<AgentView> = {}): AgentView => ({ id, name: id, installed: true, signedIn: true, models: [], ...extra });

const CODEX_SIGNED_OUT = view('codex', { signedIn: false, signInCommand: 'codex login' });
const CODEX_SIGNED_IN = view('codex', {
  version: '1.2.3',
  allowance: {
    plan: 'Plus',
    readAt: Date.now(),
    windows: [
      { name: '5 hours', usedPercent: 40 },
      // A minute of margin, so the words read "3 h 0 min" and not "2 h 59 min" by the time they are drawn.
      { name: 'Week', usedPercent: 82, resetsAt: Date.now() + 3 * 3_600_000 + 60_000 },
    ],
  },
});

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(responses: AgentView[][]) {
  const fetchMock = vi.fn(async (_url: string) => json({ agents: responses.shift() ?? [] }));
  // The Terminal switch on the same page asks for its own state: it gets its own answer, not the one meant for the agents.
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (url.startsWith('/api/agents') ? (init ? (fetchMock as (...args: unknown[]) => Promise<Response>)(url, init) : fetchMock(url)) : json({ on: false })));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AgentsSettings />);
  });
  await flush();
  return { container, fetchMock };
}

describe('AgentsSettings', () => {
  it('says the programs run on the person’s own plans and that Full Access covers them', async () => {
    const { container } = await render([[view('codex')]]);
    expect(container.textContent).toContain('These programs run on your own plans. Codoptic never sees your sign-in. Full Access covers them too.');
  });

  it('shows every allowance window as a meter, with the plan name and when it resets', async () => {
    const { container } = await render([[CODEX_SIGNED_IN]]);
    expect(container.textContent).toContain('Signed in · Plus plan');
    expect(container.textContent).toContain('5 hours: 40% used');
    expect(container.textContent).toContain('Week: 82% used');
    expect(container.textContent).toContain('Resets in 3 h 0 min');
    const meters = Array.from(container.querySelectorAll<HTMLElement>('[role="meter"]')).map((meter) => meter.getAttribute('aria-valuenow'));
    expect(meters).toEqual(['40', '82']);
  });

  it('asks the programs again when "I signed in" is pressed, and shows the new state', async () => {
    const { container, fetchMock } = await render([[CODEX_SIGNED_OUT], [CODEX_SIGNED_IN]]);
    expect(container.textContent).toContain('Not signed in');
    expect(container.textContent).toContain('codex login');
    const signedIn = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'I signed in');
    expect(signedIn).toBeDefined();
    await act(async () => {
      signedIn?.click();
    });
    await flush();
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual(['/api/agents', '/api/agents?again=1']);
    expect(container.textContent).toContain('Signed in');
    expect(container.textContent).toContain('Week: 82% used');
  });

  it('keeps what is not installed to one line with where to get it', async () => {
    const { container } = await render([[view('codex'), view('cursor', { installed: false })]]);
    expect(container.querySelector('#agent-cursor-heading')).toBeNull();
    expect(container.querySelector('a[title="How to install Cursor"]')?.getAttribute('href')).toBe('https://cursor.com/docs/cli/acp');
  });

  it('removes an agent the person added, even when its program is missing', async () => {
    const { container, fetchMock } = await render([[view('own:my-agent', { installed: false })], []]);
    expect(container.textContent).toContain('My agent');
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Remove My agent from the list"]')?.click());
    await flush();
    expect(fetchMock.mock.calls.at(-1)).toEqual(['/api/agents?id=own%3Amy-agent', { method: 'DELETE' }]);
    expect(container.textContent).not.toContain('My agent');
  });

  it('links to the budget page', async () => {
    const { container } = await render([[view('codex')]]);
    expect(container.querySelector('a[href="#budgets"]')?.textContent).toBe('Budgets');
  });

  it('is reached by the #agents hash', () => {
    expect(SETTINGS_SECTIONS).toContain('agents');
    expect(sectionFromHash('#agents')).toBe('agents');
  });
});

describe('an agent that did not start', () => {
  it('is said to have failed, with why, and is not told to sign in', async () => {
    const { container } = await render([[view('own:mine', { name: 'Mine', signedIn: null, broken: true, signInCommand: undefined, problem: 'Mine did not start: Error: Cannot find module' })]]);
    expect(container.textContent).toContain('It did not start');
    expect(container.textContent).toContain('Cannot find module');
    expect(container.textContent).not.toContain('Sign in inside');
    expect(container.textContent).not.toContain('I signed in');
  });
});
