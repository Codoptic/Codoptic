import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDiagramStore } from '@/lib/state/store';
import { DriftPanel } from '../DriftPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

const report = {
  recordedCommit: null,
  currentCommit: null,
  isGit: false,
  checked: 1,
  unchanged: 0,
  invalid: [],
  missing: [],
  moved: [{ nodeName: 'Session', source: 'lib/auth/session.ts:42', path: 'lib/auth/session.ts', line: 42, to: 'lib/session.ts', via: 'name' as const }],
  lines: [],
  newModules: [],
  preparedRequest: null,
  updates: [{ nodeName: 'Session', kind: 'set-source' as const, source: 'lib/session.ts:42' }],
};

describe('DriftPanel', () => {
  it('keeps Check against the code as words, then puts Check again on an icon', async () => {
    useDiagramStore.setState({
      dslText: 'node Session',
      generatedProjects: [{ id: 'p1', name: 'Demo', dsl: 'node Session', createdAt: 0, source: { root: '/Users/me/repo', commit: null } }],
      activeProjectId: 'p1',
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(report), { status: 200, headers: { 'content-type': 'application/json' } })));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<DriftPanel />));
    const first = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Check against the code');
    expect(first).toBeTruthy();
    await act(async () => {
      first!.click();
    });
    const again = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Check again' || button.textContent?.trim() === 'Check again');
    expect(again).toBeTruthy();
    expect(again?.getAttribute('aria-label')).toBe('Check again');
    expect(again?.textContent?.trim()).toBe('');
    expect(container.textContent).toContain('Update 1');
  });

  it('puts Add the new modules on an icon and keeps Update as words', async () => {
    useDiagramStore.setState({
      dslText: 'node Session',
      generatedProjects: [{ id: 'p1', name: 'Demo', dsl: 'node Session', createdAt: 0, source: { root: '/Users/me/repo', commit: null } }],
      activeProjectId: 'p1',
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      ...report,
      newModules: ['src/token.ts'],
      preparedRequest: 'Add src/token.ts to the diagram.',
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<DriftPanel />));
    const first = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Check against the code');
    expect(first).toBeTruthy();
    await act(async () => {
      first!.click();
    });
    const add = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Add the new modules' || button.textContent?.trim() === 'Add the new modules');
    expect(add).toBeTruthy();
    expect(add?.getAttribute('aria-label')).toBe('Add the new modules');
    expect(add?.textContent?.trim()).toBe('');
    expect(container.textContent).toContain('Update 1');
  });
});
