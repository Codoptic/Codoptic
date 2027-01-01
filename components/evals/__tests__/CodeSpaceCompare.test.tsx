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

describe('V1-E7 point 2: a comparison refused for trust offers the trust question where it is shown', () => {
  it('shows the instruction files and one press that trusts them, and does not start the comparison', async () => {
    const view = { trusted: false, instructionHash: 'a'.repeat(64), files: 1, previews: [{ path: '.codoptic/skills/answer-fix/SKILL.md', status: 'new', content: 'Answer in one line.', size: 19, shown: 19 }], unchanged: [], omitted: [] };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/code-space/folder-trust') && !init?.method) return json(view);
      if (url.startsWith('/api/code-space/folder-trust')) return json({ trusted: true });
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'compare') return json({ error: 'Codoptic does not use this project\'s agents, skills and rules until you trust them, so there is nothing to compare yet.', trustNeeded: true }, 409);
      if (body.do === 'list') return json({ cases: [{ id: 'c1', input: 'Set it', expected: 'Done', checks: [] }] });
      if (body.do === 'estimate') return json({ free: true });
      if (body.do === 'unsaved') return json({ tracked: [], untracked: [] });
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root!.render(<CodeSpaceCompare projectRoot="/p" item="skill:answer-fix" copy="project" baseline={{ label: 'Saved version', text: 'Saved' }} model={model} />));
    await flush();
    await act(async () => compareButton().click());
    await flush();
    const trustButton = [...container!.querySelectorAll('button')].find((item) => item.textContent?.trim() === 'Trust these files') as HTMLButtonElement | undefined;
    expect(trustButton).toBeDefined();
    expect(container!.textContent).toContain('Answer in one line.');
    await act(async () => trustButton!.click());
    await flush();
    const pressed = fetchMock.mock.calls.find(([url, init]) => String(url).startsWith('/api/code-space/folder-trust') && init?.method === 'POST');
    expect(JSON.parse(String(pressed?.[1]?.body))).toEqual({ root: '/p', instructionHash: 'a'.repeat(64) });
    expect(container!.textContent).toContain('Trusted. Press Compare to start.');
  });
});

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

  it('pressing Stop, or a run ending, keeps keyboard focus on Compare, not the page', async () => {
    let state: 'running' | 'stopped' = 'running';
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('compareId=')) {
        return json({ compareId: 'run12345', item: 'skill:answer-fix', state, runsFinished: 2, runsPlanned: 12, startedAt: Date.now() - 1000, updatedAt: Date.now() });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'stop') { state = 'stopped'; return json({ ok: true }); }
      if (body.do === 'list') return json({ cases: [{ id: 'c1', input: 'Set it', expected: 'Done', checks: [] }] });
      if (body.do === 'estimate') return json({ free: true });
      if (body.do === 'unsaved') return json({ tracked: [], untracked: [] });
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    window.localStorage.setItem('codoptic.compare:/p:skill:answer-fix', 'run12345');
    await act(async () => root!.render(<CodeSpaceCompare projectRoot="/p" item="skill:answer-fix" copy="project" baseline={{ label: 'Saved version', text: 'Saved' }} model={model} />));
    await flush();
    const stop = container!.querySelector('button[title^="Keeps the runs"]') as HTMLButtonElement;
    expect(stop).not.toBeNull();
    stop.focus();
    await act(async () => stop.click());
    // The server says stopped on the next read; the Stop button goes away then.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1700)); });
    await flush();
    expect(container!.querySelector('button[title^="Keeps the runs"]')).toBeNull();
    expect(document.activeElement).toBe(compareButton());
  });

  it('a comparison the server stopped on a restart says so, and says the finished runs are kept', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('compareId=')) {
        return json({ compareId: 'run12345', item: 'skill:answer-fix', state: 'stopped', runsFinished: 3, runsPlanned: 30, startedAt: 1, updatedAt: 2, error: 'The server stopped before this comparison finished. The runs that finished are kept.' });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'list') return json({ cases: [] });
      if (body.do === 'estimate') return json({ free: true });
      if (body.do === 'unsaved') return json({ tracked: [], untracked: [] });
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    window.localStorage.setItem('codoptic.compare:/p:skill:answer-fix', 'run12345');
    await act(async () => root!.render(<CodeSpaceCompare projectRoot="/p" item="skill:answer-fix" copy="project" baseline={{ label: 'Saved version', text: 'Saved' }} model={model} />));
    await flush();
    await flush();
    expect(container!.textContent).toContain('The server stopped before this comparison finished. The runs that finished are kept.');
    expect(container!.querySelector('button[title^="Keeps the runs"]')).toBeNull();
  });
});
