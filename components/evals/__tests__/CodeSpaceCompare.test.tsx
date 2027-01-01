import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeSpaceCompare } from '../CodeSpaceCompare';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const model = { providerId: 'nvidia', model: 'free-model' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const compareButton = () => [...container!.querySelectorAll('button')].find((item) => item.textContent?.trim() === 'Compare') as HTMLButtonElement;

describe('V1-E6 point 3: keyboard focus is never lost to the page', () => {
  it('pressing Compare keeps focus on Compare while the comparison runs', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'compare') return json({ compareId: 'run12345', state: 'running', runsPlanned: 2 }, 202);
      if (body.do === 'list') return json({ cases: [{ id: 'c1', input: 'Set it', expected: 'Done', checks: [] }] });
      if (body.do === 'estimate') return json({ free: true });
      if (body.do === 'unsaved') return json({ tracked: [], untracked: [] });
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root!.render(<CodeSpaceCompare projectRoot="/p" item="skill:answer-fix" copy="project" baseline={{ label: 'Saved version', text: 'Saved' }} model={model} />));
    await flush();
    const compare = compareButton();
    compare.focus();
    await act(async () => compare.click());
    await flush();
    // Stop has appeared and the run is going. A disabled button drops focus to the page, so Compare must stay enabled and focused.
    expect(container!.querySelector('button[title^="Keeps the runs"]')).not.toBeNull();
    expect(compareButton().disabled).toBe(false);
    expect(document.activeElement).toBe(compareButton());
  });
});
