import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentPanel } from '../AgentPanel';
import { executeRunStream } from '../workspace/agentRunExecutor';
import { makeEnv } from './support/runStreamEnv';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

describe('a message sent while offline', () => {
  it('is not shown as a raw "Failed to fetch" error, and is marked as not sent', async () => {
    const env = makeEnv();
    const onNotSent = vi.fn();
    await executeRunStream({
      lifecycle: env.lifecycle,
      deps: env.deps,
      state: env.state,
      signal: new AbortController().signal,
      openInitial: async () => {
        throw new TypeError('Failed to fetch');
      },
      openResume: async () => new Response(null, { status: 500 }),
      getRunId: () => null,
      readError: async () => 'unused',
      onNotSent,
    });
    expect(onNotSent).toHaveBeenCalledTimes(1);
    expect(onNotSent).toHaveBeenCalledWith({ reason: 'unreachable' });
    expect(env.getSession().messages.map((message) => message.content)).not.toContain('⚠ Failed to fetch');
    expect(env.lifecycle.failureRecorded).toBe(false);
    expect(env.lifecycle.terminalSeen).toBe(true);
  });

  it('says the device is offline when the browser reports no network', async () => {
    const env = makeEnv();
    const onNotSent = vi.fn();
    await executeRunStream({
      lifecycle: env.lifecycle,
      deps: env.deps,
      state: env.state,
      signal: new AbortController().signal,
      openInitial: async () => {
        throw new TypeError('Failed to fetch');
      },
      openResume: async () => new Response(null, { status: 500 }),
      getRunId: () => null,
      readError: async () => 'unused',
      isOffline: () => true,
      onNotSent,
    });
    expect(onNotSent).toHaveBeenCalledWith({ reason: 'offline' });
  });
});

describe('AgentPanel for a message that was not sent', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    if (root) act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  it('says Codoptic could not be reached when the device is online, and keeps the message with one Retry', () => {
    const session: CodeSpaceAgentSession = {
      id: 'session-1',
      projectId: 'project-1',
      title: 'New conversation',
      status: 'blocked',
      mode: 'code',
      messages: [{ id: 'u1', role: 'user', content: 'hello offline', createdAt: Date.now(), metadata: { notSent: true, notSentReason: 'unreachable' } }],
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
    const onRetryNotSent = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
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
          onOpenPlanFile={vi.fn()}
          onRetryNotSent={onRetryNotSent}
        />,
      );
    });
    expect(container.textContent).not.toContain('Failed to fetch');
    expect(container.textContent).toContain('Codoptic could not be reached. Your message is kept.');
    expect(container.textContent).not.toContain('You are offline');
    const retry = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Retry');
    expect(retry).toBeDefined();
    act(() => retry?.click());
    expect(onRetryNotSent).toHaveBeenCalledWith('u1');
  });
});
