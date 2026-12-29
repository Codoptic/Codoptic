import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentPanel } from '../AgentPanel';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

/** Two conversation panels on one page, as the split view shows them. */
let root: Root | null = null;
let host: HTMLDivElement | null = null;

function session(id: string, projectId: string): CodeSpaceAgentSession {
  return {
    id,
    projectId,
    title: `Conversation ${id}`,
    status: 'planning',
    mode: 'plan',
    messages: [{ id: `${id}-1`, role: 'assistant', content: `Hello from ${id}.`, createdAt: 1 }],
    toolCalls: [],
    plan: [],
    clarifyingQuestions: [],
    todos: [],
    changesets: [],
    verificationResults: [],
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    localCacheVersion: 0,
    toolBudget: 50,
    toolCallCount: 0,
    filesChanged: [],
    agentChangesets: [],
    runInfo: { startedAt: Date.now() } as never,
  };
}

interface PaneProps {
  id: string;
  active: boolean;
  running?: boolean;
  onCancelRun?: () => void;
  draftPrompt?: string;
  draftPromptVersion?: number;
  onOpenBeside?: () => void;
}

/** Renders the two panels the way the workspace does: the active one gets the live props, the other its own state. */
function renderPair(left: PaneProps, right: PaneProps) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const sessions = [session('one', 'p1'), session('two', 'p2')];
  const pane = (props: PaneProps) => {
    const current = sessions.find((item) => item.id === props.id)!;
    return (
      <AgentPanel
        session={current}
        sessions={[current]}
        paneActive={props.active}
        isRunning={!!props.running}
        onCancelRun={props.onCancelRun ?? vi.fn()}
        onOpenBeside={props.onOpenBeside}
        toolBudget={50}
        pendingDiffs={[]}
        appliedDiffs={[]}
        providerSummary="foundry/gpt-5-mini"
        agentMode={'plan' as CodeSpaceAgentMode}
        executionPolicy={'manual' as CodeSpaceExecutionPolicy}
        onOpenModelConfig={vi.fn()}
        onGenerateDiagram={vi.fn()}
        onAgentModeChange={vi.fn()}
        onExecutionPolicyChange={vi.fn()}
        canGenerateDiagram={false}
        onSelectSession={vi.fn()}
        onRenameSession={vi.fn()}
        onSubmitPrompt={vi.fn()}
        onEditPrompt={vi.fn()}
        onAcceptDiff={vi.fn()}
        onRejectDiff={vi.fn()}
        onOpenPlanFile={vi.fn()}
        draftPrompt={props.draftPrompt}
        draftPromptVersion={props.draftPromptVersion}
      />
    );
  };
  act(() => {
    root!.render(
      <div>
        <div data-testid="left">{pane(left)}</div>
        <div data-testid="right">{pane(right)}</div>
      </div>,
    );
  });
  return {
    left: host.querySelector<HTMLElement>('[data-testid="left"]')!,
    right: host.querySelector<HTMLElement>('[data-testid="right"]')!,
  };
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  expect(document.body.childElementCount).toBe(0);
});

const escape = () => act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
const composerText = (node: HTMLElement) => node.querySelector('[data-agent-composer] [contenteditable]')?.textContent ?? '';

describe('two conversation panes', () => {
  it('Escape stops only the run in the active pane', () => {
    const onLeft = vi.fn();
    const onRight = vi.fn();
    renderPair({ id: 'one', active: false, running: true, onCancelRun: onLeft }, { id: 'two', active: true, running: true, onCancelRun: onRight });
    escape();
    expect(onRight).toHaveBeenCalledTimes(1);
    expect(onLeft).not.toHaveBeenCalled();
  });

  it('shows each pane its own run state, not the other conversation\'s', () => {
    const { left, right } = renderPair({ id: 'one', active: false, running: false }, { id: 'two', active: true, running: true });
    expect(right.querySelector('[role="status"]')?.textContent).toBe('Agent is working.');
    expect(left.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Agent is working.');
  });

  it('keeps each pane\'s draft with that pane', () => {
    const { left, right } = renderPair({ id: 'one', active: true, draftPrompt: 'alpha draft', draftPromptVersion: 1 }, { id: 'two', active: false });
    expect(composerText(left)).toContain('alpha draft');
    expect(composerText(right)).toBe('');
  });

  it('offers Open beside in each pane header when the workspace provides it', () => {
    const onOpenBeside = vi.fn();
    const { left } = renderPair({ id: 'one', active: true, onOpenBeside }, { id: 'two', active: false });
    const button = left.querySelector<HTMLButtonElement>('button[aria-label="Open a conversation beside this one"]');
    expect(button).not.toBeNull();
    act(() => button!.click());
    expect(onOpenBeside).toHaveBeenCalledTimes(1);
  });
});
