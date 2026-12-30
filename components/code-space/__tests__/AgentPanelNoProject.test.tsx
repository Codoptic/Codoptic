import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';
import { AgentPanel } from '../AgentPanel';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function createSession(): CodeSpaceAgentSession {
  return {
    id: 'session-1',
    projectId: 'project-1',
    title: 'New conversation',
    status: 'planning',
    mode: 'code',
    messages: [],
    toolCalls: [],
    plan: [],
    clarifyingQuestions: [],
    todos: [],
    changesets: [],
    verificationResults: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    archived: false,
    localCacheVersion: 0,
    toolBudget: 50,
    toolCallCount: 0,
    filesChanged: [],
    agentChangesets: [],
  };
}

function panelProps(overrides: Partial<React.ComponentProps<typeof AgentPanel>> = {}) {
  const session = createSession();
  return {
    session,
    sessions: [session],
    isRunning: false,
    toolBudget: 50,
    pendingDiffs: [],
    appliedDiffs: [],
    providerSummary: 'foundry/gpt-5-mini',
    agentMode: 'code' as CodeSpaceAgentMode,
    executionPolicy: 'manual' as CodeSpaceExecutionPolicy,
    onOpenModelConfig: vi.fn(),
    onGenerateDiagram: vi.fn(),
    onAgentModeChange: vi.fn(),
    onExecutionPolicyChange: vi.fn(),
    canGenerateDiagram: false,
    onSelectSession: vi.fn(),
    onRenameSession: vi.fn(),
    onSubmitPrompt: vi.fn(),
    onEditPrompt: vi.fn(),
    onCancelRun: vi.fn(),
    onAcceptDiff: vi.fn(),
    onRejectDiff: vi.fn(),
    onOpenPlanFile: vi.fn(),
    ...overrides,
  };
}

function render(props: React.ComponentProps<typeof AgentPanel>) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(<AgentPanel {...props} />);
  });
  return container;
}

function editor(host: HTMLElement): HTMLDivElement {
  const el = host.querySelector<HTMLDivElement>('[data-testid="mention-editor"]');
  if (!el) throw new Error('editor missing');
  return el;
}

function typeIntoEditor(host: HTMLElement, text: string) {
  act(() => {
    const made = (editor(host) as unknown as HTMLElement & { editor: Editor }).editor;
    made.commands.focus('end');
    made.view.dispatch(made.state.tr.insertText(text));
  });
}

function pressEnter(host: HTMLElement) {
  act(() => {
    editor(host).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  expect(document.body.childElementCount).toBe(0);
});

describe('AgentPanel with no project open', () => {
  it('keeps the typed message, says to open a folder, and offers the folder dialog when Enter is pressed', () => {
    const onOpenFolder = vi.fn();
    const onSubmitPrompt = vi.fn();
    const host = render(
      panelProps({
        onSubmitPrompt,
        projectBar: { projects: [], activeProject: undefined, onSelectProject: vi.fn(), onOpenFolder, onBranchSwitched: vi.fn() } as never,
      }),
    );

    typeIntoEditor(host, 'add a health check');
    pressEnter(host);

    expect(onSubmitPrompt).not.toHaveBeenCalled();
    expect(editor(host).textContent).toContain('add a health check');
    const hint = host.querySelector<HTMLElement>('[data-testid="no-project-hint"]');
    expect(hint?.textContent).toContain('Open a folder to send this. Your message is kept.');
    const button = hint?.querySelector<HTMLButtonElement>('button');
    expect(button?.textContent).toContain('Open a folder');
    act(() => button?.click());
    expect(onOpenFolder).toHaveBeenCalledTimes(1);
  });

  it('sends the kept message once a folder is open', () => {
    const onSubmitPrompt = vi.fn();
    const props = panelProps({
      onSubmitPrompt,
      projectBar: { projects: [], activeProject: undefined, onSelectProject: vi.fn(), onOpenFolder: vi.fn(), onBranchSwitched: vi.fn() } as never,
    });
    const host = render(props);
    typeIntoEditor(host, 'add a health check');
    pressEnter(host);
    expect(onSubmitPrompt).not.toHaveBeenCalled();

    act(() => {
      root?.render(<AgentPanel {...props} projectRootPath="/work/demo" />);
    });
    expect(editor(host).textContent).toContain('add a health check');
    expect(host.querySelector('[data-testid="no-project-hint"]')).toBeNull();
    pressEnter(host);
    expect(onSubmitPrompt).toHaveBeenCalledTimes(1);
    expect(String(onSubmitPrompt.mock.calls[0]?.[0])).toContain('add a health check');
  });
});
