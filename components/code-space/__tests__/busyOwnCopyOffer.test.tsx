import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentPanel } from '../AgentPanel';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
// Every panel a test mounts, so a test that renders more than once cannot leave one behind.
const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];

function createSession(): CodeSpaceAgentSession {
  return {
    id: 'session-1',
    projectId: 'project-1',
    title: 'Plan session',
    status: 'planning',
    mode: 'plan',
    messages: [
      {
        id: 'msg-1',
        role: 'assistant',
        content: 'Plan ready.',
        createdAt: Date.now(),
      },
    ],
    toolCalls: [],
    plan: [],
    clarifyingQuestions: [],
    planMarkdown: {
      filePath: '.agent/plans/session-1.md',
      content: '# Plan',
      createdAt: Date.now(),
      buildStatus: 'available',
    },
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

/** A new container and root for one panel, tracked so it is unmounted when the test ends. */
function mountRoot(): void {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  mounted.push({ root, container });
}

/** Opens a menu by its button's name and gives the text of its items. */
function openMenu(within: HTMLElement, name: string): string[] {
  act(() => within.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)?.click());
  return Array.from(document.querySelectorAll('[role^="menuitem"]')).map((node) => node.textContent ?? '');
}

function renderPanel(
  onOpenPlanFile = vi.fn(),
  overrides: Partial<React.ComponentProps<typeof AgentPanel>> = {},
) {
  const session = createSession();
  mountRoot();

  act(() => {
    root?.render(
      <AgentPanel
        session={session}
        sessions={[session]}
        isRunning={false}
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
        onCancelRun={vi.fn()}
        onAcceptDiff={vi.fn()}
        onRejectDiff={vi.fn()}
        onOpenPlanFile={onOpenPlanFile}
        {...overrides}
      />,
    );
  });

  return { container: container as unknown as HTMLDivElement, onOpenPlanFile };
}

afterEach(() => {
  // Unmounting a root that a test already unmounted does nothing.
  for (const panel of mounted.splice(0)) {
    act(() => panel.root.unmount());
    panel.container.remove();
  }
  root = null;
  container = null;
  // Nothing may stay mounted once a test ends. A test that renders twice used to leave its first panel behind; its effects were still
  // flushing when the environment was torn down, and the full run failed once with "window is not defined" from react-dom.
  expect(document.body.childElementCount).toBe(0);
});


/** The session of a run that the project's other run kept out: the person's request, then the notice that offers its own copy. */
function refusedSession(): CodeSpaceAgentSession {
  const session = createSession();
  const now = 1_800_000_000_000;
  return {
    ...session,
    messages: [
      { id: 'user-1', role: 'user', content: 'Refactor the parser.', createdAt: now },
      { id: 'notice-1', role: 'system', content: '⚠ This project is busy with another run.', createdAt: now + 1, metadata: { offerOwnCopy: true } },
    ],
  };
}

const offerButton = () => Array.from(document.querySelectorAll('button')).find((node) => node.textContent?.trim() === 'Run it in its own copy');

describe('the busy offer', () => {
  it('offers "Run it in its own copy" on the refused request, and sends that request in its own copy when pressed', () => {
    const onSubmitPrompt = vi.fn();
    const session = refusedSession();
    renderPanel(vi.fn(), { session, sessions: [session], onSubmitPrompt });
    const button = offerButton();
    expect(button).toBeDefined();
    expect(button?.disabled).toBe(false);
    act(() => button?.click());
    expect(onSubmitPrompt).toHaveBeenCalledWith('Refactor the parser.', [], { ownCopy: true });
  });

  it('does not offer it for a failure without the busy flag', () => {
    const session = refusedSession();
    const plain = { ...session, messages: session.messages.map((message) => (message.id === 'notice-1' ? { ...message, metadata: undefined } : message)) };
    renderPanel(vi.fn(), { session: plain, sessions: [plain] });
    expect(offerButton()).toBeUndefined();
  });

  it('is disabled while another run of the conversation is working', () => {
    const session = refusedSession();
    renderPanel(vi.fn(), { session, sessions: [session], isRunning: true });
    expect(offerButton()?.disabled).toBe(true);
  });
});
