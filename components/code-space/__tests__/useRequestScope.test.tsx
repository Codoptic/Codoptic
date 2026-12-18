import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRequestScope } from '../workspace/useRequestScope';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let scope!: ReturnType<typeof useRequestScope>;

function Harness({ projectId }: { projectId: string | null }) {
  // eslint-disable-next-line react-hooks/globals -- test harness exposes the hook result to assertions
  scope = useRequestScope(projectId);
  return null;
}

/** A fetch that never answers on its own and rejects when its signal aborts. */
function stubHangingFetch() {
  const signals: AbortSignal[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((_input: unknown, init?: RequestInit) => {
      const signal = init?.signal as AbortSignal;
      signals.push(signal);
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    }),
  );
  return signals;
}

const render = (projectId: string | null) => act(() => root!.render(<Harness projectId={projectId} />));

beforeEach(() => {
  root = createRoot(document.createElement('div'));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
});

describe('useRequestScope', () => {
  it('aborts only the previous project requests on a project switch', async () => {
    const signals = stubHangingFetch();
    render('a');
    const forA = scope.requestInProject('a', '/api/x').catch((e: Error) => e.name);
    scope.requestInProject('b', '/api/y').catch(() => undefined);
    scope.request('/api/z').catch(() => undefined);
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false, false]);

    render('b');
    expect(await forA).toBe('AbortError');
    // The project being switched to, and app-scoped requests, keep running.
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false, false]);
  });

  it('aborts everything on unmount', async () => {
    stubHangingFetch();
    render('a');
    const inflight = scope.request('/api/z').then(() => 'ok', (e: Error) => e.name);
    const inProject = scope.requestInProject('a', '/api/y').then(() => 'ok', (e: Error) => e.name);
    act(() => root!.unmount());
    root = null;
    expect(await inflight).toBe('AbortError');
    expect(await inProject).toBe('AbortError');
  });

  it('honours a caller-supplied signal as well', async () => {
    stubHangingFetch();
    render('a');
    const controller = new AbortController();
    const result = scope.request('/api/z', { signal: controller.signal }).then(() => 'ok', (e: Error) => e.name);
    controller.abort();
    expect(await result).toBe('AbortError');
  });
});
