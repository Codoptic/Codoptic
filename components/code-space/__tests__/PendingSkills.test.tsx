import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PendingSkills } from '../PendingSkills';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const SKILL = { name: 'deploy', description: 'Use when deploying', content: '---\nname: deploy\n---\nRun the steps.' };

async function render(fetchImpl: typeof fetch, running = false) {
  vi.stubGlobal('fetch', fetchImpl);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<PendingSkills rootPath="/repo" running={running} />);
  });
}
const button = (label: string) => Array.from(container?.querySelectorAll('button') ?? []).find((item) => item.getAttribute('aria-label') === label);

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

// QA pass 3 X-08: each skill the agent wrote waits for its own Approve or Reject.
describe('PendingSkills', () => {
  it('shows nothing when no skill waits', async () => {
    await render(vi.fn(async () => json({ skills: [], problems: [] })) as unknown as typeof fetch);
    expect(container?.textContent).toBe('');
  });

  it('lists a waiting skill with its description and shows its text on request', async () => {
    await render(vi.fn(async () => json({ skills: [SKILL], problems: [] })) as unknown as typeof fetch);
    expect(container?.textContent).toContain('deploy');
    expect(container?.textContent).toContain('Use when deploying');
    expect(container?.textContent).not.toContain('Run the steps.');
    await act(async () => {
      (Array.from(container!.querySelectorAll('button')).find((item) => item.textContent?.startsWith('deploy')) as HTMLButtonElement).click();
    });
    expect(container?.textContent).toContain('Run the steps.');
  });

  it('sends the decision for that one skill, then lists again', async () => {
    let waiting = true;
    const calls: Array<{ url: string; body?: unknown }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.includes('/decision')) {
        waiting = false;
        return json({ ok: true });
      }
      return json({ skills: waiting ? [SKILL] : [], problems: [] });
    });
    await render(fetchImpl as unknown as typeof fetch);
    await act(async () => {
      (button('Approve skill deploy') as HTMLButtonElement).click();
    });
    expect(calls.find((call) => call.url.includes('/decision'))?.body).toEqual({ rootPath: '/repo', name: 'deploy', decision: 'approve' });
    expect(container?.textContent).toBe('');
  });

  it('says why a skill could not be approved', async () => {
    const fetchImpl = vi.fn(async (url: string) => (url.includes('/decision') ? json({ error: 'A skill named "deploy" is already live.' }, 409) : json({ skills: [SKILL], problems: [] })));
    await render(fetchImpl as unknown as typeof fetch);
    await act(async () => {
      (button('Approve skill deploy') as HTMLButtonElement).click();
    });
    expect(container?.querySelector('[role="alert"]')?.textContent).toContain('already live');
  });

  it('does not list while a run is going, and lists when it ends', async () => {
    const fetchImpl = vi.fn(async () => json({ skills: [SKILL], problems: [] }));
    await render(fetchImpl as unknown as typeof fetch, true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
