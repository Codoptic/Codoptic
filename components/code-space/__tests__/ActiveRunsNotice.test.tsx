import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

async function renderNotice(variant?: 'limit' | 'always', ownRunShown?: boolean) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<ActiveRunsNotice variant={variant} ownRunShown={ownRunShown} />);
  });
  return container;
}

function findButton(label: string) {
  return Array.from(container?.querySelectorAll('button') ?? []).find((button) => button.getAttribute('aria-label') === label);
}

/** A run that has worked for a while asks before it stops: the person's yes is the confirm button. */
function confirmStop() {
  Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Stop the run')?.click();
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
    await act(async () => {
      confirmStop();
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

describe('ActiveRunsNotice variant "always"', () => {
  let visibility: 'visible' | 'hidden' = 'visible';

  function setVisibility(next: 'visible' | 'hidden') {
    visibility = next;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  beforeEach(() => {
    // Fake only the timers the polling uses, so promise and Response handling keeps running.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    container?.remove();
    container = null;
    vi.useRealTimers();
    delete (document as unknown as { visibilityState?: string }).visibilityState;
  });

  it('is hidden entirely when no runs hold a slot', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ runs: [] })));

    const rendered = await renderNotice('always');

    expect(rendered.textContent).toBe('');
    expect(rendered.querySelector('[role="region"]')).toBeNull();
    expect(rendered.querySelectorAll('button')).toHaveLength(0);
  });

  it('shows a collapsed summary with the number of active runs and no stop buttons', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ runs: [ALPHA, BETA] })));

    const rendered = await renderNotice('always');
    const summary = Array.from(rendered.querySelectorAll('button')).find((button) => button.textContent?.includes('Active runs (2)'));

    expect(summary).toBeDefined();
    expect(summary?.getAttribute('aria-expanded')).toBe('false');
    expect(findButton('Stop run in Alpha')).toBeUndefined();
    expect(findButton('Stop run in Beta')).toBeUndefined();
  });

  it('expands to the same list with a Stop button per run and the no-client hint', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ runs: [ALPHA, BETA] })));

    const rendered = await renderNotice('always');
    const summary = Array.from(rendered.querySelectorAll('button')).find((button) => button.textContent?.includes('Active runs (2)'));
    await act(async () => {
      summary?.click();
    });

    expect(summary?.getAttribute('aria-expanded')).toBe('true');
    expect(rendered.textContent).toContain('Alpha');
    expect(rendered.textContent).toContain('Beta');
    expect(rendered.textContent?.match(/no client attached/g)).toHaveLength(1);
    expect(findButton('Stop run in Alpha')).toBeDefined();
    expect(findButton('Stop run in Beta')).toBeDefined();
  });

  it('stops the chosen run through the cancel route, reloads, and hides once none remain', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ runs: [ALPHA] }))
      .mockResolvedValueOnce(jsonResponse({ run: null, aborted: true }))
      .mockResolvedValueOnce(jsonResponse({ runs: [] }));
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderNotice('always');
    const summary = Array.from(rendered.querySelectorAll('button')).find((button) => button.textContent?.includes('Active runs (1)'));
    await act(async () => {
      summary?.click();
    });
    await act(async () => {
      findButton('Stop run in Alpha')?.click();
    });
    await act(async () => {
      confirmStop();
    });

    const [cancelUrl, cancelInit] = fetchMock.mock.calls[1] ?? [];
    expect(cancelUrl).toBe('/api/code-space/runs/run-alpha/cancel');
    expect(cancelInit).toMatchObject({ method: 'POST' });
    expect(fetchMock.mock.calls[2]?.[0]).toBe('/api/code-space/runs/active');
    expect(rendered.textContent).toBe('');
  });

  // A failed Stop must keep its message through the reload that follows it.
  it('shows the server error when stopping a run fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ runs: [ALPHA] }))
      .mockResolvedValueOnce(jsonResponse({ error: 'Run already finished' }, 409))
      .mockResolvedValueOnce(jsonResponse({ runs: [ALPHA] }));
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderNotice('always');
    await act(async () => {
      Array.from(rendered.querySelectorAll('button')).find((button) => button.textContent?.includes('Active runs (1)'))?.click();
    });
    await act(async () => {
      findButton('Stop run in Alpha')?.click();
    });
    await act(async () => {
      confirmStop();
    });

    expect(rendered.querySelector('[role="alert"]')?.textContent).toContain('Run already finished');
  });

  it('shows the error line when the active runs cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'Server unavailable' }, 500)));

    const rendered = await renderNotice('always');

    expect(rendered.querySelector('[role="alert"]')?.textContent).toContain('Server unavailable');
  });

  it('polls the active runs every 10 seconds while the tab is visible', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ runs: [ALPHA] }));
    vi.stubGlobal('fetch', fetchMock);

    await renderNotice('always');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await advance(9_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not poll while the tab is hidden, and resumes when it becomes visible', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ runs: [ALPHA] }));
    vi.stubGlobal('fetch', fetchMock);

    await renderNotice('always');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await advance(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('clears its polling timer on unmount', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ runs: [ALPHA] }));
    vi.stubGlobal('fetch', fetchMock);

    await renderNotice('always');
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    act(() => root?.unmount());
    root = null;
    expect(vi.getTimerCount()).toBe(0);

    const callsAtUnmount = fetchMock.mock.calls.length;
    await advance(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(callsAtUnmount);
  });

  it('keeps the default "limit" variant unchanged: no summary, no polling', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ runs: [ALPHA] }));
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderNotice();
    expect(rendered.textContent).toContain('Runs holding the slots');
    expect(rendered.textContent).not.toContain('Active runs (');

    await advance(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not count the panel’s own run once it has ended', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ runs: [ALPHA] }));
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderNotice('always', true);
    fetchMock.mockImplementation(async () => jsonResponse({ runs: [] }));
    await act(async () => root?.render(<ActiveRunsNotice variant="always" ownRunShown={false} />));
    expect(rendered.textContent).toBe('');
    await advance(2_500);
    expect(rendered.textContent).toBe('');
    // A run started elsewhere is listed as before.
    fetchMock.mockImplementation(async () => jsonResponse({ runs: [BETA] }));
    await advance(10_000);
    expect(rendered.textContent).toContain('Active runs (1)');
  });

  it('waits for a second run when the panel already shows its own', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ runs: [ALPHA] })));
    expect((await renderNotice('always', true)).textContent).toBe('');
    act(() => root?.unmount());
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ runs: [ALPHA, BETA] })));
    expect((await renderNotice('always', true)).textContent).toContain('Active runs (2)');
  });
});
