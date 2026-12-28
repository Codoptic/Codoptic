import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DetailsPane } from '../DetailsPane';
import type { CodeSpaceProject } from '@/lib/code-space/core';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const project: CodeSpaceProject = {
  id: 'p',
  name: 'Codoptic',
  sourceType: 'local',
  rootPath: '/work/project',
  createdAt: 0,
  updatedAt: 0,
  treeState: {},
  active: true,
  permissions: { canRead: true, canWrite: true },
};

describe('project details', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes('pull=1')) return new Response(JSON.stringify({ pull: null }), { status: 200 });
      if (url.includes('/api/code-space/details')) {
        return new Response(JSON.stringify({ git: { branch: 'main', added: 2, removed: 0, files: 1, ahead: 0, onGitHub: true }, instructions: ['AGENTS.md'], notes: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ servers: [] }), { status: 200 });
    }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

  it('offers Create a pull request as an icon with a tooltip, not a worded button', async () => {
    const onAsk = vi.fn();
    act(() => root.render(<DetailsPane project={project} changeCount={1} busy={false} onShowChanges={() => {}} onOpenFile={() => {}} onOpenRules={() => {}} onOpenServers={() => {}} onAsk={onAsk} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const button = host.querySelector('[aria-label="Create a pull request"]') as HTMLButtonElement | null;
    expect(button).toBeTruthy();
    expect(button?.textContent?.trim()).toBe('');
    await act(async () => button!.click());
    expect(onAsk).toHaveBeenCalledWith(expect.stringContaining('open a pull request'));
  });
});
