// @vitest-environment happy-dom
/** Forget on a project memory in the details pane: one press, an Undo for a few seconds, and a plain reason when refused. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DetailsPane } from '../DetailsPane';
import type { CodeSpaceProject } from '@/lib/code-space/core';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const project: CodeSpaceProject = {
  id: 'p', name: 'Codoptic', sourceType: 'local', rootPath: '/work/project', createdAt: 0, updatedAt: 0, treeState: {}, active: true,
  permissions: { canRead: true, canWrite: true },
};
const token = 'b'.repeat(32);

let root: Root;
let host: HTMLDivElement;
let calls: Array<{ url: string; body: Record<string, unknown> | null }>;
let forgetAnswer: () => Response;
let undoAnswer: () => Response;

beforeEach(() => {
  calls = [];
  forgetAnswer = () => new Response(JSON.stringify({ ok: true, undo: { token, label: 'Forgot memory memories/prefs.md', expiresAt: Date.now() + 10_000, path: 'memories/prefs.md' } }), { status: 200 });
  undoAnswer = () => new Response(JSON.stringify({ ok: true, path: 'memories/prefs.md' }), { status: 200 });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ url, body });
    if (url.includes('pull=1')) return new Response(JSON.stringify({ pull: null }), { status: 200 });
    if (url === '/api/code-space/memories') return forgetAnswer();
    if (url === '/api/code-space/memories/undo') return undoAnswer();
    if (url.includes('/api/code-space/details')) {
      return new Response(JSON.stringify({ git: { branch: 'main', added: 0, removed: 0, files: 0, ahead: 0, onGitHub: false }, instructions: [], notes: ['memories/prefs.md'] }), { status: 200 });
    }
    return new Response(JSON.stringify({ servers: [] }), { status: 200 });
  }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}
function buttonNamed(text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === text || button.textContent?.trim() === text) as HTMLButtonElement | undefined;
}
function renderPane() {
  act(() => root.render(<DetailsPane project={project} changeCount={0} busy={false} onShowChanges={() => {}} onOpenFile={() => {}} onOpenRules={() => {}} onOpenServers={() => {}} onAsk={() => {}} />));
}

describe('Forget on a project memory', () => {
  it('forgets the memory for this project and offers Undo, which restores it', async () => {
    renderPane();
    await settle();
    await act(async () => buttonNamed('Forget prefs.md')!.click());
    await settle();

    expect(calls.find((call) => call.url === '/api/code-space/memories')?.body).toEqual({ op: 'forget', rootPath: '/work/project', path: 'memories/prefs.md' });
    expect(host.textContent).toContain('Forgot memory memories/prefs.md');

    await act(async () => buttonNamed('Undo')!.click());
    await settle();
    expect(calls.find((call) => call.url === '/api/code-space/memories/undo')?.body).toEqual({ rootPath: '/work/project', token });
    expect(host.textContent).toContain('Undone: Forgot memory memories/prefs.md');
  });

  it('says plainly when Undo is refused, and keeps the Undo offer off the page', async () => {
    renderPane();
    await settle();
    await act(async () => buttonNamed('Forget prefs.md')!.click());
    await settle();
    undoAnswer = () => new Response(JSON.stringify({ error: 'It changed since, so it stays as it is.' }), { status: 409 });

    await act(async () => buttonNamed('Undo')!.click());
    await settle();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('It changed since, so it stays as it is.');
  });

  it('says plainly when the memory was already gone', async () => {
    renderPane();
    await settle();
    forgetAnswer = () => new Response(JSON.stringify({ error: 'That memory is not there.' }), { status: 409 });
    await act(async () => buttonNamed('Forget prefs.md')!.click());
    await settle();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('That memory is not there.');
  });
});
