import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActiveRunsNotice } from '../ActiveRunsNotice';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const ALPHA = { runId: 'run-alpha', projectName: 'Alpha', headless: false, startedAt: Date.now() - 5 * 60_000, attachedClients: 0 };
const BETA = { runId: 'run-beta', projectName: 'Beta', headless: true, startedAt: Date.now(), attachedClients: 2 };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function renderNotice() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<ActiveRunsNotice />);
  });
  return container;
}

function findButton(label: string) {
  return Array.from(container?.querySelectorAll('button') ?? []).find((button) => button.getAttribute('aria-label') === label);
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('ActiveRunsNotice', () => {
  it('lists the active runs with their age and flags runs with no client attached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ runs: [ALPHA, BETA] })));

    const rendered = await renderNotice();

    expect(rendered.textContent).toContain('Alpha');
    expect(rendered.textContent).toContain('5 min');
    expect(rendered.textContent).toContain('Beta');
    expect(rendered.textContent?.match(/no client attached/g)).toHaveLength(1);
    expect(findButton('Stop run in Alpha')).toBeDefined();
    expect(findButton('Stop run in Beta')).toBeDefined();
  });

  it('stops the chosen run through the cancel route and refreshes the list', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ runs: [ALPHA] }))
      .mockResolvedValueOnce(jsonResponse({ run: null, aborted: true }))
      .mockResolvedValueOnce(jsonResponse({ runs: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await renderNotice();
    const stop = findButton('Stop run in Alpha');
    await act(async () => {
      stop?.click();
    });

    const [cancelUrl, cancelInit] = fetchMock.mock.calls[1] ?? [];
    expect(cancelUrl).toBe('/api/code-space/runs/run-alpha/cancel');
    expect(cancelInit).toMatchObject({ method: 'POST' });
    expect(fetchMock.mock.calls[2]?.[0]).toBe('/api/code-space/runs/active');
    expect(container?.textContent).toContain('No other runs are active.');
  });

  it('shows the empty state when no runs hold a slot', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ runs: [] })));

    const rendered = await renderNotice();

    expect(rendered.textContent).toContain('No other runs are active.');
    expect(rendered.querySelectorAll('button')).toHaveLength(0);
  });

  it('shows an error line when the active runs cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'Server unavailable' }, 500)));

    const rendered = await renderNotice();

    expect(rendered.querySelector('[role="alert"]')?.textContent).toContain('Server unavailable');
  });
});
