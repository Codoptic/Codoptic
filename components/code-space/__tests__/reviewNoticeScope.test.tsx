import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentPanel } from '../AgentPanel';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const session = (id: string): CodeSpaceAgentSession => ({
  id,
  projectId: 'project-1',
  title: `Conversation ${id}`,
  status: 'planning',
  mode: 'plan',
  messages: [{ id: `${id}-msg`, role: 'assistant', content: 'Done.', createdAt: Date.now() }],
  toolCalls: [],
  plan: [],
  clarifyingQuestions: [],
  planMarkdown: { filePath: `.agent/plans/${id}.md`, content: '# Plan', createdAt: Date.now(), buildStatus: 'available' },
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
});

let root: Root;
let host: HTMLDivElement;

/** The panel for one conversation. Switching conversation renders the same root with another session. */
function panel(sessionId: string, draftPrompt?: string) {
  const current = session(sessionId);
  return (
    <AgentPanel
      session={current}
      sessions={[current]}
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
      onOpenPlanFile={vi.fn()}
      projectRootPath="/work/proj-scope"
      draftPrompt={draftPrompt}
      draftPromptVersion={draftPrompt ? 1 : 0}
    />
  );
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

beforeEach(() => {
  localStorage.clear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('the review notice belongs to the conversation it was started in', () => {
  it('does not show conversation A’s "review is running" notice in conversation B', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 'rev-1' })));
    await act(async () => { root.render(panel('session-a', '/code-review')); });
    await flush();
    const form = host.querySelector('form')!;
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
    expect(host.textContent).toContain('The review is running.');

    await act(async () => { root.render(panel('session-b')); });
    await flush();
    expect(host.textContent).not.toContain('The review is running.');
  });
});
