import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RepoInput } from '../RepoInput';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ defaultPath: '/Users/me/repo', entries: [] }), { status: 200, headers: { 'content-type': 'application/json' } })));
  window.localStorage.setItem('codoptic:ui-preferences:v1', JSON.stringify({
    repoSourceType: 'local',
    repoPath: '/Users/me/repo',
    repoIgnoredFolders: ['dist'],
  }));
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  window.localStorage.removeItem('codoptic:ui-preferences:v1');
  vi.unstubAllGlobals();
});

describe('RepoInput', () => {
  it('puts Put all back on an icon and keeps Scan it first as words', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<RepoInput onScan={() => undefined} maxMode={false} onMaxModeChange={() => undefined} instructionMode={false} onInstructionModeChange={() => undefined} />);
    });
    const back = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Put all back' || button.textContent?.trim() === 'Put all back');
    expect(back).toBeTruthy();
    expect(back?.getAttribute('aria-label')).toBe('Put all back');
    expect(back?.textContent?.trim()).toBe('');
    expect(container.textContent).toContain('Scan it first');
  });
});
