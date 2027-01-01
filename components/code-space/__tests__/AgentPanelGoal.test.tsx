import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The goal card is checked on its own here: its own data is fetched from the server.
vi.mock('@/components/improve/ImproveGoal', () => ({ ImproveGoal: () => <div data-testid="goal-card">Goal card</div> }));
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

describe('AgentPanel: a goal started from a new conversation (V2 point 4)', () => {
  it('shows the goal card even before the conversation has a message', () => {
    const host = render(panelProps({ projectBar: { projects: [], activeProject: undefined, onSelectProject: vi.fn(), onOpenFolder: vi.fn(), onBranchSwitched: vi.fn() } as never }));
    expect(host.querySelector('[data-testid="goal-card"]')).not.toBeNull();
  });
});
