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
  onOpenBeside?: (sessionId: string | null) => void;
  conversations?: () => Array<{ id: string; title: string; project: string; updatedAt: number }>;
}

const projectOf = (id: string) => (id === 'two' ? 'p2' : 'p1');

/** Renders the two panels the way the workspace does: the active one gets the live props, the other its own state. */
function renderPair(left: PaneProps, right: PaneProps) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const pane = (props: PaneProps) => {
    const current = session(props.id, projectOf(props.id));
    return (
      <AgentPanel
        session={current}
        sessions={[current]}
        paneActive={props.active}
        isRunning={!!props.running}
        onCancelRun={props.onCancelRun ?? vi.fn()}
        onOpenBeside={props.onOpenBeside}
        conversations={props.conversations}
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
  const draw = (l: PaneProps, r: PaneProps) =>
    act(() => {
      root!.render(
        <div>
          <div data-testid="left">{pane(l)}</div>
          <div data-testid="right">{pane(r)}</div>
        </div>,
      );
    });
  draw(left, right);
  return {
    left: host.querySelector<HTMLElement>('[data-testid="left"]')!,
    right: host.querySelector<HTMLElement>('[data-testid="right"]')!,
    rerender: (l: PaneProps, r: PaneProps) => draw(l, r),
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

  it("shows each pane its own run state, not the other conversation's", () => {
    const { left, right } = renderPair({ id: 'one', active: false, running: false }, { id: 'two', active: true, running: true });
    expect(right.querySelector('[role="status"]')?.textContent).toBe('Agent is working.');
    expect(left.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Agent is working.');
  });

  it('keeps each pane\'s draft with that pane', () => {
    const { left, right } = renderPair({ id: 'one', active: true, draftPrompt: 'alpha draft', draftPromptVersion: 1 }, { id: 'two', active: false });
    expect(composerText(left)).toContain('alpha draft');
    expect(composerText(right)).toBe('');
  });

  it('keeps an unsent draft with its conversation when another one replaces the pane', () => {
    const view = renderPair({ id: 'one', active: true, draftPrompt: 'unsent words', draftPromptVersion: 1 }, { id: 'two', active: false });
    expect(composerText(view.left)).toContain('unsent words');
    // The pane now shows a different conversation: the words of 'one' are not carried into it.
    view.rerender({ id: 'three', active: true }, { id: 'two', active: false });
    expect(composerText(view.left)).toBe('');
    // Showing 'one' again brings its words back.
    view.rerender({ id: 'one', active: true }, { id: 'two', active: false });
    expect(composerText(view.left)).toContain('unsent words');
  });

  it('keeps the draft of a pane that is closed and reopened on its conversation', () => {
    const view = renderPair({ id: 'one', active: true, draftPrompt: 'keep me', draftPromptVersion: 1 }, { id: 'two', active: false });
    view.rerender({ id: 'two', active: true }, { id: 'two', active: false });
    view.rerender({ id: 'one', active: true }, { id: 'two', active: false });
    expect(composerText(view.left)).toContain('keep me');
  });

  it('the header menu offers a new conversation and the most recent ones, and opens the chosen one', () => {
    const onOpenBeside = vi.fn();
    const conversations = () => [
      { id: 'one', title: 'Current', project: 'Alpha', updatedAt: 9 },
      { id: 'two', title: 'Billing fix', project: 'Beta', updatedAt: 8 },
    ];
    const { left } = renderPair({ id: 'one', active: true, onOpenBeside, conversations }, { id: 'two', active: false });
    const trigger = left.querySelector<HTMLButtonElement>('button[aria-label="Open a conversation beside this one"]');
    expect(trigger).not.toBeNull();
    act(() => trigger!.click());
    const items = Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
    const labels = items.map((item) => item.textContent ?? '');
    expect(labels.some((label) => label.includes('New conversation'))).toBe(true);
    expect(labels.some((label) => label.includes('Billing fix'))).toBe(true);
    // The conversation already in view is not offered again.
    expect(labels.some((label) => label.includes('Current'))).toBe(false);
    act(() => items.find((item) => item.textContent?.includes('Billing fix'))!.click());
    expect(onOpenBeside).toHaveBeenCalledWith('two');
  });

  it('applies an inserted draft once: showing the pane again does not write it back', () => {
    const view = renderPair({ id: 'one', active: true, draftPrompt: 'inserted text', draftPromptVersion: 1 }, { id: 'two', active: false });
    expect(composerText(view.left)).toContain('inserted text');
    // The workspace clears the draft once it is in the composer.
    view.rerender({ id: 'one', active: false }, { id: 'two', active: true });
    view.rerender({ id: 'one', active: true }, { id: 'two', active: false });
    expect(composerText(view.left)).toContain('inserted text');
    expect(composerText(view.right)).toBe('');
  });
});
