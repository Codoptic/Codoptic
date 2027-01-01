import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentPanel } from '../AgentPanel';
import type { CodeSpaceAgentSession, CodeSpaceMessage } from '@/lib/code-space/core';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function createSession(messages: CodeSpaceMessage[]): CodeSpaceAgentSession {
  return {
    id: 'session-1',
    projectId: 'project-1',
    title: 'Code session',
    status: 'planning',
    mode: 'code',
    messages,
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

async function renderWithMessages(messages: CodeSpaceMessage[]) {
  const session = createSession(messages);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <AgentPanel
        session={session}
        sessions={[session]}
        isRunning={false}
        toolBudget={50}
        pendingDiffs={[]}
        appliedDiffs={[]}
        providerSummary="foundry/gpt-5-mini"
        agentMode={'code' as CodeSpaceAgentMode}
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
      />,
    );
  });
  return container;
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('AgentPanel run-limit notice', () => {
  it('shows the active runs notice when the newest system message is a run-limit refusal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ runs: [] }), { status: 200 })));

    const rendered = await renderWithMessages([
      { id: 'm1', role: 'user', content: 'Fix the bug', createdAt: 1 },
      { id: 'm2', role: 'system', content: '⚠ Too many runs are active (2 of 2). Wait for one to finish.', createdAt: 2 },
    ]);

    expect(rendered?.querySelector('[aria-label="Active runs"]')).not.toBeNull();
  });

  it('hides the notice when a later system message replaces the run-limit refusal', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ runs: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderWithMessages([
      { id: 'm1', role: 'system', content: '⚠ Too many runs are active (2 of 2). Wait for one to finish.', createdAt: 1 },
      { id: 'm2', role: 'system', content: '⚠ Approaching tool budget (3/5).', createdAt: 2 },
    ]);

    expect(rendered?.querySelector('[aria-label="Active runs"]')).toBeNull();
    expect(rendered?.textContent).not.toContain('Runs holding the slots');
    // The always-visible summary lists runs on its own, so the only requests allowed are reads (active runs, access, which providers have a key, a sleeping run, this conversation's goal), never a cancel.
    expect(fetchMock.mock.calls.every((call) => ((call as unknown[])[1] as RequestInit | undefined)?.method === undefined)).toBe(true);
    expect(fetchMock.mock.calls.map((call) => (call as unknown[])[0]).filter((url) => url !== '/api/code-space/goals/session-1' && url !== '/api/code-space/access' && url !== '/api/agent/keys' && !String(url).startsWith('/api/code-space/wakes?') && !String(url).startsWith('/api/analytics/usage'))).toEqual(['/api/code-space/runs/active']);
  });
});
