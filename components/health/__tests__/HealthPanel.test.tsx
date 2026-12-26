import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HealthPanel } from '../HealthPanel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const report = {
  checkedAt: '2026-12-25T00:00:00.000Z',
  overall: 'failed',
  results: [
    { id: 'node', name: 'Node.js version', status: 'ok', found: 'Node 24.11.1.', fix: null },
    { id: 'git', name: 'Git', status: 'failed', found: 'Git was not found.', fix: 'Install Git.' },
  ],
};

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  fetchMock = vi.fn(async () => Response.json(report));
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<HealthPanel />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const runButton = () => [...container.querySelectorAll('button')].find((item) => item.textContent?.includes('Run checks'))!;

it('does not run any check on page load', () => {
  expect(fetchMock).not.toHaveBeenCalled();
  expect(container.textContent).toContain('Not run yet');
});

it('runs the checks with one POST to the health route when Run is pressed, then lists each result', async () => {
  await act(async () => runButton().click());
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('/api/health');
  expect(init.method).toBe('POST');
  expect(container.textContent).toContain('Node.js version');
  expect(container.textContent).toContain('Git was not found.');
  expect(container.textContent).toContain('Fix: Install Git.');
  expect(container.textContent).toContain('1 check failed');
});

it('shows the route error when the checks cannot run', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'The health checks could not run.' }, { status: 500 }));
  await act(async () => runButton().click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('The health checks could not run.');
});

it('says the rows are from an earlier run when a new run fails', async () => {
  await act(async () => runButton().click());
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'The health checks could not run.' }, { status: 500 }));
  await act(async () => runButton().click());
  expect(container.textContent).toContain('These results are from an earlier run.');
  expect(container.textContent).toContain('Git was not found.');
  expect(container.textContent).not.toContain('Every check passed');
});

it('shows the word for each result, not only its colour', async () => {
  await act(async () => runButton().click());
  expect(container.textContent).toContain('Passed');
  expect(container.textContent).toContain('Failed');
});
