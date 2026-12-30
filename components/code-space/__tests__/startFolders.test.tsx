import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentPanel } from '../AgentPanel';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function createSession(): CodeSpaceAgentSession {
  return {
    id: 'session-1', projectId: null, title: 'New conversation', status: 'planning', mode: 'code', messages: [], toolCalls: [], plan: [],
    clarifyingQuestions: [], todos: [], changesets: [], verificationResults: [], createdAt: Date.now(), updatedAt: Date.now(), archived: false,
    localCacheVersion: 0, toolBudget: 50, toolCallCount: 0, filesChanged: [], agentChangesets: [],
  } as unknown as CodeSpaceAgentSession;
}

function props(overrides: Partial<React.ComponentProps<typeof AgentPanel>> = {}) {
  const session = createSession();
  return {
    session, sessions: [session], isRunning: false, toolBudget: 50, pendingDiffs: [], appliedDiffs: [], providerSummary: 'foundry/gpt-5-mini',
    agentMode: 'code', executionPolicy: 'manual', onOpenModelConfig: vi.fn(), onGenerateDiagram: vi.fn(), onAgentModeChange: vi.fn(),
    onExecutionPolicyChange: vi.fn(), canGenerateDiagram: false, onSelectSession: vi.fn(), onRenameSession: vi.fn(), onSubmitPrompt: vi.fn(),
    onEditPrompt: vi.fn(), onCancelRun: vi.fn(), onAcceptDiff: vi.fn(), onRejectDiff: vi.fn(), onOpenPlanFile: vi.fn(),
    ...overrides,
  } as React.ComponentProps<typeof AgentPanel>;
}

function render(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(element));
  return container;
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('the start screen with no folder open', () => {
  it('lists recent folders with the conversation each was left on, and opens one with a single press', () => {
    const onOpenStartFolder = vi.fn();
    const host = render(
      <AgentPanel {...props({
        startFolders: [{ path: '/work/demo-app', name: 'demo-app', conversation: 'Fix the login redirect' }, { path: '/work/other', name: 'other' }],
        onOpenStartFolder,
        projectBar: { projects: [], activeProject: undefined, onSelectProject: vi.fn(), onOpenFolder: vi.fn(), onBranchSwitched: vi.fn() } as never,
      })} />,
    );

    const list = host.querySelector<HTMLElement>('[aria-label="Recent folders"]');
    expect(list).not.toBeNull();
    expect(list?.textContent).toContain('demo-app');
    expect(list?.textContent).toContain('Fix the login redirect');
    expect(list?.textContent).toContain('other');
    const first = list?.querySelector<HTMLButtonElement>('button');
    act(() => first?.click());
    expect(onOpenStartFolder).toHaveBeenCalledWith('/work/demo-app');
  });

  it('shows no recent list when there are no recent folders', () => {
    const host = render(
      <AgentPanel {...props({
        startFolders: [],
        projectBar: { projects: [], activeProject: undefined, onSelectProject: vi.fn(), onOpenFolder: vi.fn(), onBranchSwitched: vi.fn() } as never,
      })} />,
    );
    expect(host.querySelector('[aria-label="Recent folders"]')).toBeNull();
    expect(host.textContent).toContain('Open a folder');
  });

  it('does not list a folder twice when it is both recent and a project', () => {
    const project = { id: 'project:work-demo-app', name: 'demo-app', rootPath: '/work/demo-app', sourceType: 'local', active: false } as never;
    const host = render(
      <AgentPanel {...props({
        startFolders: [{ path: '/work/demo-app', name: 'demo-app' }],
        onOpenStartFolder: vi.fn(),
        projectBar: { projects: [project], activeProject: undefined, onSelectProject: vi.fn(), onOpenFolder: vi.fn(), onBranchSwitched: vi.fn() } as never,
      })} />,
    );
    const names = [...host.querySelectorAll('button')].filter((button) => button.textContent?.includes('demo-app'));
    expect(names).toHaveLength(1);
  });
});
