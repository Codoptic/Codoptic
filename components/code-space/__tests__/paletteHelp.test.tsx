import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentPanel } from '../AgentPanel';
import { CommandPaletteProvider } from '@/components/command-palette/CommandPaletteProvider';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  window.localStorage.clear();
});

function renderInPalette() {
  const session: CodeSpaceAgentSession = {
    id: 'session-1',
    projectId: 'project-1',
    title: 'New conversation',
    status: 'planning',
    mode: 'build',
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
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <CommandPaletteProvider>
        <AgentPanel
          session={session}
          sessions={[session]}
          isRunning={false}
          toolBudget={50}
          pendingDiffs={[]}
          appliedDiffs={[]}
          providerSummary="foundry/gpt-5-mini"
          agentMode={'build' as CodeSpaceAgentMode}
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
        />
      </CommandPaletteProvider>,
    );
  });
}

function searchFor(text: string) {
  // Ctrl+K opens the palette; while it is open the same keys would close it, so open it only once.
  if (!document.querySelector('input[role="combobox"]')) {
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
    });
  }
  const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}

describe('Search results for help', () => {
  it('offers Help and Keyboard shortcuts, and Keyboard shortcuts opens the keybindings dialog', () => {
    renderInPalette();
    const helpOptions = searchFor('help');
    expect(helpOptions.some((option) => option.textContent?.includes('Help'))).toBe(true);
    const keyOptions = searchFor('keyboard shortcuts');
    const keys = keyOptions.find((option) => option.textContent?.includes('Keyboard shortcuts'));
    expect(keys).toBeDefined();
    act(() => keys?.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Shortcuts this page uses.');
  });
});
