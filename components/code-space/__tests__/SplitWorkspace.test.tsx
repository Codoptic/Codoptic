import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeSpaceAgentSession, CodeSpaceProject } from '@/lib/code-space/core';
import { createCodeSpaceProject } from '@/lib/code-space/core';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const store = vi.hoisted(() => ({
  projects: [] as CodeSpaceProject[],
  sessions: [] as CodeSpaceAgentSession[],
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/code', useSearchParams: () => new URLSearchParams() }));
vi.mock('@monaco-editor/react', () => ({ default: () => null, Editor: () => null, loader: { config: () => undefined, init: async () => ({}) } }));
vi.mock('@/components/editor/monacoDefaults', () => ({ configureMonacoForCodeFiles: () => undefined }));
vi.mock('@/lib/code-space/persistence', async () => {
  const actual = await vi.importActual<typeof import('@/lib/code-space/persistence')>('@/lib/code-space/persistence');
  return {
    ...actual,
    readCodeSpaceProjects: vi.fn(async () => store.projects),
    readCodeSpaceSessions: vi.fn(async () => store.sessions),
    readCodeSpaceTabs: vi.fn(async () => []),
    saveCodeSpaceSession: vi.fn(async () => undefined),
    deleteCodeSpaceSession: vi.fn(async () => undefined),
    flushCodeSpaceSessionWrites: vi.fn(async () => undefined),
    saveCodeSpaceProject: vi.fn(async () => undefined),
    deleteCodeSpaceProject: vi.fn(async () => undefined),
  };
});
// The run hook is stubbed: its streams are covered elsewhere. The stub answers as the real one does for the conversation on screen.
const background = vi.fn();
vi.mock('../workspace/useAgentRun', () => ({
  useAgentRun: (params: { activeSessionId: string | null }) => {
    const running = ['a', 'b'];
    const agentRunning = running.includes(params.activeSessionId ?? '');
    const noop = vi.fn(async () => undefined);
    return {
      agentRunning,
      runningSessionIds: running,
      terminalStream: '',
      pendingApprovals: [],
      setPendingApprovals: vi.fn(),
      connection: null,
      approvalsFor: () => [],
      isRunningFor: (id: string | null | undefined) => running.includes(id ?? ''),
      reattachedSessionIds: [],
      handleRunAgent: noop,
      handleDiffDecision: noop,
      handleSteer: noop,
      handleEditQueued: noop,
      handleRemoveQueued: noop,
      handleCancelRun: noop,
      restoreRunCheckpoint: noop,
      reattachInFlightSessions: vi.fn(),
      reconnectSession: vi.fn(),
    };
  },
}));

import { CodeSpaceWorkspace } from '../CodeSpaceWorkspace';
import { createSession } from '../workspace/helpers';

let root: Root | null = null;
let host: HTMLDivElement | null = null;

const PREFS = 'codoptic:code-space:preferences:v1';
const SPLIT = 'codoptic:code-space:split:v1';

function conversation(id: string, title: string, projectId: string, runId: string): CodeSpaceAgentSession {
  return {
    ...createSession(projectId, title),
    id,
    title,
    runCursor: { runId, sequence: 0 } as never,
    messages: [{ id: `${id}-m`, role: 'assistant', content: `Words in ${title}.`, createdAt: 1 }],
    updatedAt: 1,
    createdAt: 1,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  background.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/background') && init?.method === 'POST') background(String(url));
    // A project folder with a file in it is a live project; an empty listing would be swept away as dead weight.
    const body = String(url).includes('/runs/recent')
      ? { conversations: [] }
      : String(url).includes('/api/code-space/files')
        ? { entries: [{ name: 'index.ts', path: 'index.ts', type: 'file' }] }
        : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  // The split needs room for two panes; happy-dom reports no layout.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { x: 0, y: 0, top: 0, left: 0, bottom: 800, right: 1400, width: 1400, height: 800, toJSON() {} } as DOMRect;
  });
  store.projects = [
    createCodeSpaceProject({ name: 'Alpha', sourceType: 'local', rootPath: '/work/alpha', source: { sourceType: 'local', repoPath: '/work/alpha', authMode: 'none' } }),
    createCodeSpaceProject({ name: 'Beta', sourceType: 'local', rootPath: '/work/beta', source: { sourceType: 'local', repoPath: '/work/beta', authMode: 'none' } }),
  ];
  const alpha = store.projects[0]!;
  const beta = store.projects[1]!;
  store.sessions = [conversation('a', 'First chat', alpha.id, 'run-a'), conversation('b', 'Second chat', beta.id, 'run-b')];
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mountWorkspace(): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<CodeSpaceWorkspace />);
  });
  // Hydration reads storage asynchronously.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

const pane = (slot: 'a' | 'b') => host!.querySelector<HTMLElement>(`[data-slot="${slot}"]`);

describe('split view in the workspace', () => {
  it('restores both conversations, their sizes and the active pane after a reload', async () => {
    window.localStorage.setItem(PREFS, JSON.stringify({ activeProjectId: store.projects[0]!.id, activeSessionId: 'a' }));
    window.localStorage.setItem(SPLIT, JSON.stringify({ a: 'a', b: 'b', ratio: 0.6, active: 'b' }));
    await mountWorkspace();
    expect(pane('a')?.textContent).toContain('First chat');
    expect(pane('b')?.textContent).toContain('Second chat');
    expect(pane('b')?.getAttribute('data-active')).toBe('true');
    expect(host!.querySelector('[role="separator"]')?.getAttribute('aria-valuenow')).toBe('60');
    expect(host!.querySelector('[role="alert"]')).toBeNull();
  });

  it('closes the split with no error when one of its conversations was deleted', async () => {
    window.localStorage.setItem(PREFS, JSON.stringify({ activeProjectId: store.projects[0]!.id, activeSessionId: 'a' }));
    window.localStorage.setItem(SPLIT, JSON.stringify({ a: 'a', b: 'gone', ratio: 0.5, active: 'b' }));
    await mountWorkspace();
    expect(host!.querySelector('[role="separator"]')).toBeNull();
    expect(pane('a')?.textContent).toContain('First chat');
    expect(host!.querySelector('[role="alert"]')).toBeNull();
    expect(host!.textContent ?? '').not.toContain('gone');
  });

  it('sends a shortcut only to the conversation in the active pane', async () => {
    window.localStorage.setItem(PREFS, JSON.stringify({ activeProjectId: store.projects[1]!.id, activeSessionId: 'b' }));
    window.localStorage.setItem(SPLIT, JSON.stringify({ a: 'a', b: 'b', ratio: 0.5, active: 'b' }));
    await mountWorkspace();
    // Ctrl+B tells the running task to go to the background. Only the active pane's run may be told.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(background).toHaveBeenCalledTimes(1);
    expect(background).toHaveBeenCalledWith('/api/code-space/runs/run-b/background');
  });

  it("shows each pane its own project, not the active pane's", async () => {
    window.localStorage.setItem(PREFS, JSON.stringify({ activeProjectId: store.projects[1]!.id, activeSessionId: 'b' }));
    window.localStorage.setItem(SPLIT, JSON.stringify({ a: 'a', b: 'b', ratio: 0.5, active: 'b' }));
    await mountWorkspace();
    expect(pane('a')?.textContent).toContain('Alpha');
    expect(pane('a')?.textContent).not.toContain('Beta');
    expect(pane('b')?.textContent).toContain('Beta');
  });

  it('asks to keep changes only in the conversation that proposed them, whichever pane is active', async () => {
    const gate = { runId: 'run-a', sessionId: 'a', awaitingConfirmation: true, filesChanged: ['index.ts'], files: [{ path: 'index.ts', deleted: false, unifiedDiff: '--- a/index.ts\n+++ b/index.ts\n@@ -1 +1 @@\n-a\n+b\n' }] };
    store.sessions = [{ ...store.sessions[0]!, diffConfirmation: gate as never }, store.sessions[1]!];
    window.localStorage.setItem(PREFS, JSON.stringify({ activeProjectId: store.projects[0]!.id, activeSessionId: 'a' }));
    window.localStorage.setItem(SPLIT, JSON.stringify({ a: 'a', b: 'b', ratio: 0.5, active: 'a' }));
    await mountWorkspace();
    expect(pane('a')?.textContent).toContain('Keep these changes?');
    expect(pane('b')?.textContent).not.toContain('Keep these changes?');
    await act(async () => { pane('b')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(pane('b')?.getAttribute('data-active')).toBe('true');
    expect(pane('a')?.textContent).toContain('Keep these changes?');
    expect(pane('b')?.textContent).not.toContain('Keep these changes?');
  });

  it('switching the active pane does not reload the files panel or move focus', async () => {
    // Both conversations in one project, so no project change can explain a reload.
    store.sessions = store.sessions.map((session) => ({ ...session, projectId: store.projects[0]!.id }));
    window.localStorage.setItem(PREFS, JSON.stringify({ activeProjectId: store.projects[0]!.id, activeSessionId: 'b' }));
    window.localStorage.setItem(SPLIT, JSON.stringify({ a: 'a', b: 'b', ratio: 0.5, active: 'b' }));
    await mountWorkspace();
    const filesCalls = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/code-space/files')).length;
    const before = filesCalls();
    await act(async () => {
      pane('a')!.querySelector<HTMLElement>('[role="status"], p, div')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(pane('a')?.getAttribute('data-active')).toBe('true');
    expect(filesCalls()).toBe(before);
    expect(document.activeElement?.closest('[data-slot="a"]') ?? null).toBeNull();
  });

  it('shows a drop target on the half a conversation is dragged to, and opens it there', async () => {
    window.localStorage.setItem(PREFS, JSON.stringify({ activeProjectId: store.projects[1]!.id, activeSessionId: 'b' }));
    await mountWorkspace();
    const area = host!.querySelector<HTMLElement>('section[aria-label="Conversation"]')!;
    const dragEvent = (type: string, clientX: number, data = '') => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clientX', { value: clientX });
      Object.defineProperty(event, 'dataTransfer', { value: { types: ['application/x-codoptic-session'], getData: () => data } });
      Object.defineProperty(event, 'relatedTarget', { value: null });
      return event;
    };
    await act(async () => {
      area.dispatchEvent(dragEvent('dragover', 1200));
    });
    expect(host!.querySelector('[data-testid="drop-target"]')?.textContent).toContain('Open beside on the right');
    await act(async () => {
      area.dispatchEvent(dragEvent('drop', 100, 'a'));
    });
    expect(host!.querySelector('[data-testid="drop-target"]')).toBeNull();
    expect(host!.querySelector('[role="separator"]')).not.toBeNull();
    expect(pane('a')?.getAttribute('data-active')).toBe('true');
  });

  it('keeps the text typed in each pane with that pane when the active pane changes', async () => {
    window.localStorage.setItem(PREFS, JSON.stringify({ activeProjectId: store.projects[0]!.id, activeSessionId: 'a' }));
    window.localStorage.setItem(SPLIT, JSON.stringify({ a: 'a', b: 'b', ratio: 0.5, active: 'a' }));
    await mountWorkspace();
    const composer = (slot: 'a' | 'b') => pane(slot)!.querySelector<HTMLElement>('[data-agent-composer] [contenteditable]')!;
    const activate = async (slot: 'a' | 'b') => {
      await act(async () => {
        pane(slot)!.querySelector<HTMLElement>('[data-agent-composer]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    };
    const typeText = async (slot: 'a' | 'b', text: string) => {
      await activate(slot);
      await act(async () => {
        const editor = composer(slot);
        const paragraph = editor.querySelector('p') ?? editor.appendChild(document.createElement('p'));
        paragraph.textContent = text;
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
    };
    await typeText('a', 'alpha words');
    await typeText('b', 'beta words');
    expect(composer('b').textContent).toContain('beta words');
    await activate('a');
    expect(composer('a').textContent).toContain('alpha words');
    expect(composer('a').textContent).not.toContain('beta words');
    await activate('b');
    expect(composer('b').textContent).toContain('beta words');
    expect(composer('b').textContent).not.toContain('alpha words');
  });
});
