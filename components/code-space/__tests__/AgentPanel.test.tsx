import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentPanel } from '../AgentPanel';
import { splitUnifiedDiffIntoHunks } from '../diffHunks';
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

describe('AgentPanel', () => {
  it('lists the messages queued during a run, and only while it runs', () => {
    const queued = { ...createSession(), queuedMessages: [{ id: 'm1', text: 'also add tests' }] };
    const props = { onEditQueued: vi.fn(), onRemoveQueued: vi.fn(), onSteer: vi.fn() };
    const running = renderPanel(vi.fn(), { session: queued, sessions: [queued], isRunning: true, ...props });
    expect(running.container.textContent).toContain('also add tests');
    expect(running.container.textContent).toMatch(/The agent reads these after its current step/);
    act(() => root?.unmount());
    container?.remove();
    const idle = renderPanel(vi.fn(), { session: queued, sessions: [queued], isRunning: false, ...props });
    expect(idle.container.textContent).not.toContain('also add tests');
  });

  it('forwards View plan clicks to the open-plan handler', () => {
    const { container, onOpenPlanFile } = renderPanel();
    const viewPlanButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.getAttribute('aria-label') === 'Open the plan',
    );

    act(() => {
      viewPlanButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onOpenPlanFile).toHaveBeenCalledWith('.agent/plans/session-1.md');
  });

  it('hides the build button once the plan has been built', () => {
    const session = createSession();
    session.planMarkdown = { ...session.planMarkdown!, buildStatus: 'completed' };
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
          onOpenPlanFile={vi.fn()}
        />,
      );
    });

    const buildButton = Array.from(container!.querySelectorAll('button')).find((button) => button.textContent?.includes('Build'));
    expect(buildButton).toBeUndefined();
  });

  it('keeps the build action visible after a failed build so the user can retry', () => {
    const session = createSession();
    session.planMarkdown = { ...session.planMarkdown!, buildStatus: 'failed' };
    const { container } = renderPanel(vi.fn(), { session });
    const buttons = Array.from(container.querySelectorAll('button'));
    const buildButton = buttons.find((button) => button.textContent?.includes('Build'));

    expect(buildButton).toBeDefined();
    expect(buildButton?.textContent).toContain('Build');
  });

  it('loads the permission rules for the open project folder, whatever the session project id is', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ rules: { allow: [], ask: [], deny: [] } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const session = { ...createSession(), projectId: undefined } as unknown as ReturnType<typeof createSession>;
      const { container } = renderPanel(vi.fn(), { session, projectRootPath: '/work/proj-open' });
      openMenu(container, 'More');
      const item = Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]')).find((node) => node.textContent?.includes('Permission rules'));
      await act(async () => {
        item?.click();
      });
      // Let the rules request and its state update finish inside act, before the environment goes away.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const urls = fetchMock.mock.calls.map((call) => String((call as unknown as [string])[0]));
      expect(urls.some((url) => url.includes('/api/code-space/permission-rules?rootPath=%2Fwork%2Fproj-open'))).toBe(true);
      expect(container.textContent).not.toMatch(/Open a project to see its permission rules/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the less used actions in one menu, by name', () => {
    const { container } = renderPanel();
    const names = openMenu(container, 'More');
    expect(names).toEqual(expect.arrayContaining([expect.stringContaining('Model and instructions'), expect.stringContaining('Draw this project as a diagram'), expect.stringContaining('Rename conversation'), expect.stringContaining('Export as Markdown')]));
  });

  it('opens changed file when clicking diff file button', () => {
    const onOpenDiffFile = vi.fn();
    const unifiedDiff = '@@ -1 +1 @@\n-a\n+b';
    const pendingDiffs = [
      {
        diffId: 'd1',
        filePath: 'src/example.ts',
        oldContent: 'a',
        newContent: 'b',
        unifiedDiff,
        hunks: splitUnifiedDiffIntoHunks(unifiedDiff, 'a', 'b'),
        hunkStatus: {},
      },
    ];
    const { container } = renderPanel(vi.fn(), { pendingDiffs, onOpenDiffFile });
    const fileButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes('example.ts'));
    act(() => {
      fileButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onOpenDiffFile).toHaveBeenCalledWith('src/example.ts');
  });

  it('leaves Keep and Undo to the Keep these changes card while that card is on screen, and keeps the file diff', () => {
    const unifiedDiff = '@@ -1 +1 @@\n-a\n+b';
    const pendingDiffs = [
      {
        diffId: 'd1',
        filePath: 'src/example.ts',
        oldContent: 'a',
        newContent: 'b',
        unifiedDiff,
        hunks: splitUnifiedDiffIntoHunks(unifiedDiff, 'a', 'b'),
        hunkStatus: {},
      },
    ];
    const diffConfirmation = { files: [{ path: 'src/example.ts' }], unifiedDiff } as unknown as React.ComponentProps<typeof AgentPanel>['diffConfirmation'];
    const { container } = renderPanel(vi.fn(), { pendingDiffs, executionPolicy: 'manual' as CodeSpaceExecutionPolicy, diffConfirmation, onDiffDecision: vi.fn() });
    expect(container.textContent).toContain('Keep these changes?');
    expect(container.textContent).toContain('example.ts');
    expect(container.querySelector('button[aria-label="Keep the change to example.ts"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Undo the change to example.ts"]')).toBeNull();
    expect(container.textContent).toContain('Show the change');
  });

  it('renders pending changes inline with patch counts and review controls', () => {
    const unifiedDiff = '@@ -1 +1 @@\n-a\n+b';
    const pendingDiffs = [
      {
        diffId: 'd1',
        filePath: 'src/example.ts',
        oldContent: 'a',
        newContent: 'b',
        unifiedDiff,
        hunks: splitUnifiedDiffIntoHunks(unifiedDiff, 'a', 'b'),
        hunkStatus: {},
      },
    ];
    const { container } = renderPanel(vi.fn(), { pendingDiffs, executionPolicy: 'manual' as CodeSpaceExecutionPolicy });
    expect(container.textContent).not.toContain('Live run');
    expect(container.textContent).not.toContain('Code changes');
    expect(container.textContent).not.toContain('Validation');
    expect(container.textContent).toContain('example.ts');
    expect(container.querySelector('button[aria-label="Keep the change to example.ts"]')).toBeTruthy();
    expect(container.querySelector('button[aria-label="Undo the change to example.ts"]')).toBeTruthy();
    const review = container.querySelector('button[aria-label="Review changes"]');
    expect(review).toBeTruthy();
    expect(review?.textContent?.trim()).toBe('');
    expect(container.textContent).toContain('+1');
    expect(container.textContent).toContain('-1');
    expect(container.textContent).toContain('Show the change');
  });

  it('keeps applied patch cards visible inline without the old code changes rail', () => {
    const appliedDiffs = [
      {
        filePath: 'components/example.tsx',
        beforeContent: 'old',
        afterContent: 'new',
        acceptedAt: Date.now(),
      },
    ];
    const { container } = renderPanel(vi.fn(), { appliedDiffs });
    expect(container.textContent).not.toContain('Code changes');
    expect(container.textContent).toContain('example.tsx');
    expect(container.textContent).toContain('Applied change');
  });

  it('shows tool calls as one collapsible line that expands to each call and its output', () => {
    const session = createSession();
    session.toolCalls = [
      {
        id: 'tool-1',
        name: 'read_file',
        status: 'success',
        summary: 'Completed in 9ms',
        input: { path: 'components/code-space/BottomPanel.tsx', startLine: 1, endLine: 80 },
        output: 'ok',
        createdAt: Date.now() - 2_000,
        updatedAt: Date.now() - 1_900,
      },
      {
        id: 'tool-2',
        name: 'search_text',
        status: 'success',
        summary: 'Completed in 12ms',
        input: { query: 'Explored x files, y searches', glob: '*.tsx' },
        output: 'ok',
        createdAt: Date.now() - 1_000,
        updatedAt: Date.now() - 900,
      },
    ];

    const { container } = renderPanel(vi.fn(), { session, sessions: [session] });

    expect(container.textContent).toContain('Read 1 file, searched 1 time');
    expect(container.textContent).not.toContain('components/code-space/BottomPanel.tsx');
    expect(container.textContent).not.toContain('Explored x files, y searches');

    const groupButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Read 1 file, searched 1 time'),
    );
    expect(groupButton?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      groupButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(groupButton?.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('Read components/code-space/BottomPanel.tsx');
    expect(container.textContent).toContain('Search "Explored x files, y searches" in *.tsx');

    const callButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Read components/code-space/BottomPanel.tsx');
    act(() => {
      callButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('pre')?.textContent).toBe('ok');

    act(() => {
      groupButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(groupButton?.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('components/code-space/BottomPanel.tsx');
  });

  it('keeps raw tool JSON out of the session subtitle', () => {
    const session = createSession();
    session.messages = [
      {
        id: 'msg-1',
        role: 'assistant',
        content: 'Thinking through the plan.',
        createdAt: Date.now() - 2_000,
      },
      {
        id: 'msg-2',
        role: 'tool',
        content: 'Started read_file: { "path": "components/code-space/BottomPanel.tsx" }',
        createdAt: Date.now() - 1_000,
      },
    ];

    const { container } = renderPanel(vi.fn(), { session, sessions: [session] });

    expect(container.textContent).toContain('Thinking through the plan.');
    expect(container.textContent).not.toContain('Started read_file: {');
  });

  it('renders mention links in chat messages as chips', () => {
    const session = createSession();
    session.messages = [
      {
        id: 'msg-1',
        role: 'user',
        content: 'Fully refactor the agentic workflow in [app/](system/app) so the project makes decisions.',
        createdAt: Date.now(),
      },
    ];

    const { container } = renderPanel(vi.fn(), { session, sessions: [session] });
    const chip = container.querySelector('[data-mention-chip="true"]');

    expect(chip).toBeTruthy();
    expect(chip?.textContent).toBe('app/');
    expect(chip?.getAttribute('title')).toBe('system/app');
    expect(chip?.getAttribute('data-mention-path')).toBe('system/app');
  });

  it('shows copy and edit actions below user prompts', async () => {
    const session = createSession();
    session.messages = [
      {
        id: 'user-1',
        role: 'user',
        content: 'Refactor this prompt',
        createdAt: Date.now(),
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        content: 'Working on it.',
        createdAt: Date.now(),
      },
    ];
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const onEditPrompt = vi.fn();
    const { container } = renderPanel(vi.fn(), { session, sessions: [session], onEditPrompt });

    const copyButton = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Copy prompt');
    const editButton = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Edit this message');

    await act(async () => {
      copyButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    act(() => {
      editButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(writeText).toHaveBeenCalledWith('Refactor this prompt');
    expect(onEditPrompt).toHaveBeenCalledWith('user-1');
  });

  it('offers to shorten the conversation up to a message or from it', async () => {
    const session = createSession();
    session.messages = [
      { id: 'user-1', role: 'user', content: 'Refactor this prompt', createdAt: Date.now() },
      { id: 'assistant-1', role: 'assistant', content: 'Working on it.', createdAt: Date.now() },
    ];
    const { container } = renderPanel(vi.fn(), { session, sessions: [session], projectRootPath: '/work/proj-open' });
    expect(container.querySelectorAll('button[aria-label="Shorten up to here"]').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('button[aria-label="Shorten from here"]').length).toBeGreaterThan(0);
    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Shorten up to here"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.body.textContent).toContain('Shorten up to here?');
  });

  describe('while a run is active', () => {
    const submit = (container: HTMLElement) =>
      act(() => {
        container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
    const flush = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    const composerText = (container: HTMLElement) =>
      container.querySelector('[data-agent-composer] [contenteditable]')?.textContent ?? '';

    it('restores the draft and shows an alert when the steer is rejected', async () => {
      const onSteer = vi.fn().mockResolvedValue({ ok: false, error: 'Run is no longer active' });
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer, draftPrompt: 'use the other API', draftPromptVersion: 1 });
      submit(container);
      expect(onSteer).toHaveBeenCalledWith('use the other API', 'queue');
      await flush();
      expect(container.querySelector('[role="alert"]')?.textContent).toBe('Run is no longer active');
      expect(composerText(container)).toContain('use the other API');
    });

    it('keeps the words-only points in the box when a Send now is refused, and clears them only once it is sent', async () => {
      const key = 'codoptic.pointed.session-1';
      sessionStorage.setItem(key, JSON.stringify([{ id: 'pt-1', note: 'make this bigger', tag: 'button', role: 'button', name: 'Save', text: 'Save', selector: '#save', selectorKind: 'id', box: { x: 1, y: 2, width: 3, height: 4 }, styles: {}, url: 'http://localhost:5173/', title: '', source: null, picture: null }]));
      const onSteer = vi.fn()
        .mockResolvedValueOnce({ ok: false, error: 'Run is no longer active' })
        .mockResolvedValueOnce({ ok: true });
      try {
        const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer, draftPrompt: 'use a bigger size', draftPromptVersion: 1 });
        const tray = () => container.querySelector('[data-pointing-tray]')?.textContent ?? '';
        const sendNow = () => act(() => (container.querySelector('button[aria-label^="Send now"]') as HTMLButtonElement).click());
        expect(tray()).toContain('make this bigger');
        sendNow();
        await flush();
        expect(tray()).toContain('make this bigger');
        expect(composerText(container)).toContain('use a bigger size');
        sendNow();
        await flush();
        expect(onSteer.mock.calls[1]?.[0]).toContain('make this bigger');
        expect(tray()).not.toContain('make this bigger');
      } finally {
        sessionStorage.removeItem(key);
      }
    });

    it('says the run is waiting for an approval when the steer reply reports it, and clears the note once the run is no longer running', async () => {
      const onSteer = vi.fn().mockResolvedValue({ ok: true, waitingForApproval: true });
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer, draftPrompt: 'also add a test', draftPromptVersion: 1 });
      submit(container);
      await flush();
      const note = container.querySelector('[data-testid="steer-waiting-note"]');
      expect(note?.textContent).toMatch(/waiting for your approval/i);
      expect(note?.getAttribute('role')).toBe('status');
      expect(container.querySelector('[role="alert"][class*="5b1d1d"]')).toBeNull();
    });

    it('does an app command itself, also while the agent works, and never sends it on', async () => {
      const onSteer = vi.fn().mockResolvedValue({ ok: true });
      const onShowTasks = vi.fn();
      const onSubmitPrompt = vi.fn();
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer, onShowTasks, onSubmitPrompt, draftPrompt: '/subtasks', draftPromptVersion: 1 });
      submit(container);
      await flush();
      expect(onShowTasks).toHaveBeenCalledTimes(1);
      expect(onSteer).not.toHaveBeenCalled();
      expect(onSubmitPrompt).not.toHaveBeenCalled();
      expect(composerText(container)).not.toContain('/subtasks');
    });

    it('names the conversation from /rename and branches with the name from /branch', async () => {
      const onFinishRename = vi.fn();
      const onBranchFromMessage = vi.fn();
      const named = renderPanel(vi.fn(), { isRunning: true, onSteer: vi.fn(), onFinishRename, draftPrompt: '/rename Login work', draftPromptVersion: 1 });
      submit(named.container);
      await flush();
      expect(onFinishRename).toHaveBeenCalledWith(expect.objectContaining({ id: 'session-1' }), 'Login work');
      act(() => root?.unmount());
      named.container.remove();
      const session = {
        ...createSession(),
        messages: [
          { id: 'user-1', role: 'user' as const, content: 'Plan this.', createdAt: Date.now() },
          { id: 'msg-1', role: 'assistant' as const, content: 'Plan ready.', createdAt: Date.now() },
        ],
      };
      const branched = renderPanel(vi.fn(), { session, sessions: [session], isRunning: true, onSteer: vi.fn(), onBranchFromMessage, draftPrompt: '/branch Try two', draftPromptVersion: 1 });
      submit(branched.container);
      await flush();
      expect(onBranchFromMessage).toHaveBeenCalledWith('user-1', 'Try two');
    });

    it('opens the health checks from /doctor without running them', async () => {
      const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ results: [] }));
      vi.stubGlobal('fetch', fetch);
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer: vi.fn(), draftPrompt: '/doctor', draftPromptVersion: 1 });
      submit(container);
      await flush();
      expect(document.body.textContent).toContain('Not run yet');
      expect(fetch.mock.calls.some((call) => String(call[0]).includes('/api/health'))).toBe(false);
      vi.unstubAllGlobals();
    });

    it('opens the recap from /recap', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ conversations: [{ sessionId: 's1', runId: 'r1', projectRoot: '/p', projectName: 'shop', title: 'Fix login', request: 'Fix login', mode: 'code', state: 'done', startedAt: 1, updatedAt: 2 }] })));
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer: vi.fn(), draftPrompt: '/recap', draftPromptVersion: 1 });
      submit(container);
      await flush();
      expect(document.body.textContent).toContain('Recap');
      expect(document.body.textContent).toContain('Fix login');
      vi.unstubAllGlobals();
    });

    it('opens the status dialog from /status', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ hooks: [], trusted: true, problem: null, unrun: [] })));
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer: vi.fn(), projectRootPath: '/work/proj-open', providerSummary: 'foundry/gpt-5-mini', draftPrompt: '/status', draftPromptVersion: 1 });
      submit(container);
      await flush();
      expect(document.body.textContent).toContain('This conversation');
      expect(document.body.textContent).toContain('/work/proj-open');
      vi.unstubAllGlobals();
    });

    it('opens the sandbox, keybindings and debug dialogs from their commands', async () => {
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (String(url).includes('/sandbox')) return Response.json({ summary: 'Shell sandbox: on (macOS Seatbelt). Commands can write only in the project.', active: true, mode: 'on' });
        if (String(url).includes('/review-eval')) return Response.json({ code: 2, output: 'Put past changes in .codoptic/review-eval/cases and recorded answers in .codoptic/review-eval/recordings.json.' });
        return Response.json({ hooks: [], trusted: true, problem: null, unrun: [] });
      }));
      const sandbox = renderPanel(vi.fn(), { isRunning: true, onSteer: vi.fn(), draftPrompt: '/sandbox', draftPromptVersion: 1 });
      submit(sandbox.container);
      await flush();
      expect(document.body.textContent).toContain('Shell sandbox');
      act(() => root?.unmount());
      container?.remove();

      const keys = renderPanel(vi.fn(), { isRunning: true, onSteer: vi.fn(), draftPrompt: '/keybindings', draftPromptVersion: 1 });
      submit(keys.container);
      await flush();
      expect(document.body.textContent).toContain('Ctrl+B');
      expect(document.body.textContent).toContain('Ctrl+T');
      act(() => root?.unmount());
      container?.remove();

      const debug = renderPanel(vi.fn(), { isRunning: true, onSteer: vi.fn(), projectRootPath: '/work/proj-open', providerSummary: 'foundry/gpt-5-mini', draftPrompt: '/debug', draftPromptVersion: 1 });
      submit(debug.container);
      await flush();
      expect(document.body.textContent).toContain('0.1.0');
      expect(document.body.textContent).toContain('/work/proj-open');
      act(() => root?.unmount());
      container?.remove();

      const scored = renderPanel(vi.fn(), { isRunning: true, onSteer: vi.fn(), projectRootPath: '/work/proj-open', draftPrompt: '/eval-review', draftPromptVersion: 1 });
      submit(scored.container);
      await flush();
      expect(document.body.textContent).toContain('.codoptic/review-eval/cases');
      vi.unstubAllGlobals();
    });

    it('saves the conversation as JSON from /export json', async () => {
      const clicks: string[] = [];
      vi.stubGlobal('URL', { createObjectURL: () => 'blob:export', revokeObjectURL: () => undefined });
      const create = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
        const node = create(tag);
        if (tag === 'a') node.click = () => { clicks.push((node as HTMLAnchorElement).download); };
        return node;
      });
      const session = { ...createSession(), messages: [{ id: 'user-1', role: 'user' as const, content: 'Fix login', createdAt: 1 }, { id: 'msg-1', role: 'assistant' as const, content: 'Fixed.', createdAt: 2 }] };
      const { container } = renderPanel(vi.fn(), { session, sessions: [session], draftPrompt: '/export json', draftPromptVersion: 1 });
      submit(container);
      await flush();
      expect(clicks).toEqual(['plan-session.json']);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    it('starts a security review from /security-review', async () => {
      const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ id: 'rev-1' }));
      vi.stubGlobal('fetch', fetch);
      const { container } = renderPanel(vi.fn(), { isRunning: false, projectRootPath: '/work/proj-open', draftPrompt: '/security-review', draftPromptVersion: 1 });
      submit(container);
      await flush();
      const review = fetch.mock.calls.find((call) => String(call[0]).includes('/api/code-space/reviews'));
      expect(review).toBeTruthy();
      expect(JSON.parse(String((review![1] as RequestInit).body))).toMatchObject({ source: { kind: 'uncommitted' }, focus: 'security' });
      vi.unstubAllGlobals();
    });

    it('opens the hooks dialog from /hooks', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ hooks: [{ event: 'PreToolUse', command: './guard.sh' }], trusted: false, problem: null, unrun: [] })));
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer: vi.fn(), projectRootPath: '/work/proj-open', draftPrompt: '/hooks', draftPromptVersion: 1 });
      submit(container);
      await flush();
      expect(document.body.textContent).toContain('Commands this project runs around the agent');
      expect(document.body.textContent).toContain('./guard.sh');
      vi.unstubAllGlobals();
    });

    it('asks the agent to move the run from /cd', async () => {
      const onSteer = vi.fn().mockResolvedValue({ ok: true });
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer, projectRootPath: '/work/proj-open', draftPrompt: '/cd agent-copy', draftPromptVersion: 1 });
      submit(container);
      await flush();
      expect(onSteer).toHaveBeenCalledWith(expect.stringMatching(/session_move to agent-copy/), 'queue');
    });

    it('starts a review from /code-review the same way as /review', async () => {
      const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ id: 'rev-1' }));
      vi.stubGlobal('fetch', fetch);
      const { container } = renderPanel(vi.fn(), { isRunning: false, projectRootPath: '/work/proj-open', draftPrompt: '/code-review', draftPromptVersion: 1 });
      submit(container);
      await flush();
      expect(fetch.mock.calls.some((call) => String(call[0]).includes('/api/code-space/reviews'))).toBe(true);
      vi.unstubAllGlobals();
    });

    it('opens the helpers dialog from /agents instead of the tasks pane', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ agents: [], projectTrusted: false })));
      const onShowTasks = vi.fn();
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer: vi.fn(), onShowTasks, draftPrompt: '/agents', draftPromptVersion: 1 });
      submit(container);
      await flush();
      expect(onShowTasks).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain('Named helpers the agent can start');
      vi.unstubAllGlobals();
    });

    it('turns /subtask into a request for a background helper', async () => {
      const onSteer = vi.fn().mockResolvedValue({ ok: true });
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer, draftPrompt: '/subtask check the links', draftPromptVersion: 1 });
      submit(container);
      await flush();
      expect(onSteer.mock.calls[0]?.[0]).toContain('background: true');
      expect(onSteer.mock.calls[0]?.[0]).toContain('check the links');
    });

    it('Send now steers the run immediately instead of queueing the message', async () => {
      const onSteer = vi.fn().mockResolvedValue({ ok: true });
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer, draftPrompt: 'switch to postgres', draftPromptVersion: 1 });
      const button = Array.from(container.querySelectorAll('button')).find((b) => b.getAttribute('aria-label')?.startsWith('Send now'));
      expect(button).toBeTruthy();
      act(() => button!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
      expect(onSteer).toHaveBeenCalledWith('switch to postgres', 'steer');
      await flush();
    });

    it('offers no Send now button when nothing is typed', () => {
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer: vi.fn() });
      expect(Array.from(container.querySelectorAll('button')).some((b) => b.getAttribute('aria-label')?.startsWith('Send now'))).toBe(false);
    });

    it('keeps the composer cleared when the steer is accepted (or the handler returns nothing)', async () => {
      const onSteer = vi.fn().mockResolvedValue({ ok: true });
      const { container } = renderPanel(vi.fn(), { isRunning: true, onSteer, draftPrompt: 'keep going', draftPromptVersion: 1 });
      submit(container);
      await flush();
      expect(container.querySelector('[role="alert"][class*="5b1d1d"]')).toBeNull();
      expect(composerText(container)).not.toContain('keep going');

      const legacy = vi.fn();
      act(() => root?.unmount());
      container.remove();
      const second = renderPanel(vi.fn(), { isRunning: true, onSteer: legacy, draftPrompt: 'again', draftPromptVersion: 1 });
      submit(second.container);
      await flush();
      expect(legacy).toHaveBeenCalled();
      expect(composerText(second.container)).not.toContain('again');
    });

    it('exposes an accessible Stop control and a polite status region', () => {
      const onCancelRun = vi.fn();
      const { container } = renderPanel(vi.fn(), { isRunning: true, onCancelRun });
      const stop = container.querySelector<HTMLButtonElement>('button[aria-label="Stop the agent run"]')!;
      expect(stop).toBeTruthy();
      expect(stop.className).toContain('ui-target');
      act(() => stop.click());
      expect(onCancelRun).toHaveBeenCalledTimes(1);
      const status = container.querySelector('[role="status"][aria-live="polite"]');
      expect(status?.textContent).toBe('Agent is working.');
    });

    it('says "Reconnected to the running task" for a reattached run', () => {
      const { container } = renderPanel(vi.fn(), { isRunning: true, reattached: true });
      expect(container.textContent).toContain('Reconnected to the running task');
      expect(container.querySelector('[role="status"]')?.textContent).toBe('Reconnected to the running task.');
    });

    it('offers Try again after the connection to a task was lost, and only then', () => {
      const lost = { ...createSession(), status: 'interrupted' as const, connectionLost: true };
      const onReconnect = vi.fn();
      const { container } = renderPanel(vi.fn(), { session: lost, sessions: [lost], onReconnect });
      const button = Array.from(container.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === 'Try again' || b.textContent === 'Try again');
      expect(button).toBeTruthy();
      expect(container.textContent).toContain('Connection lost. The task may still be running.');
      act(() => button!.click());
      expect(onReconnect).toHaveBeenCalledTimes(1);
    });

    it('does not offer Try again for a run the server no longer has, or while a run is live', () => {
      const gone = { ...createSession(), status: 'interrupted' as const };
      const noFlag = renderPanel(vi.fn(), { session: gone, sessions: [gone], onReconnect: vi.fn() });
      expect(noFlag.container.querySelector('button[aria-label="Try again"]')).toBeNull();
      const lost = { ...createSession(), status: 'interrupted' as const, connectionLost: true };
      const running = renderPanel(vi.fn(), { session: lost, sessions: [lost], isRunning: true, onReconnect: vi.fn() });
      expect(running.container.querySelector('button[aria-label="Try again"]')).toBeNull();
    });

    it('stops a running agent on Escape', () => {
      const onCancelRun = vi.fn();
      renderPanel(vi.fn(), { isRunning: true, onCancelRun, session: { ...createSession(), runInfo: { startedAt: Date.now() } as never } });
      act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      expect(onCancelRun).toHaveBeenCalledTimes(1);
    });

    it('leaves Escape to an open command list', () => {
      const onCancelRun = vi.fn();
      renderPanel(vi.fn(), { isRunning: true, onCancelRun, session: { ...createSession(), runInfo: { startedAt: Date.now() } as never } });
      const list = document.body.appendChild(document.createElement('div'));
      list.setAttribute('role', 'listbox');
      act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      expect(onCancelRun).not.toHaveBeenCalled();
      list.remove();
    });

    it('opens the rewind question after two Escapes when nothing is running', () => {
      const session = { ...createSession(), messages: [{ id: 'user-1', role: 'user' as const, content: 'Fix login', createdAt: 1 }, { id: 'msg-1', role: 'assistant' as const, content: 'Fixed.', createdAt: 2 }] };
      renderPanel(vi.fn(), { session, sessions: [session] });
      act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      expect(document.body.textContent).toContain('Go back to your last message?');
    });

    it('shows a distinct reconnecting state', () => {
      const { container } = renderPanel(vi.fn(), { isRunning: true, reconnecting: { attempt: 2, max: 5 } });
      expect(container.textContent).toContain('Connection lost. Reconnecting (2/5)');
      expect(container.querySelector('[role="status"]')?.textContent).toContain('Reconnecting, attempt 2 of 5');
    });

    it('says the model is taking a while after 45 seconds with no new words or steps', async () => {
      vi.useFakeTimers();
      try {
        const { container } = renderPanel(vi.fn(), { isRunning: true });
        expect(container.textContent).not.toContain('taking a while');
        await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
        expect(container.textContent).toContain('The model is taking a while');
        expect(container.querySelector('[role="status"]')?.textContent).toContain('taking a while');
        expect(container.querySelector('button[aria-label="Stop the agent run"]')).toBeTruthy();
      } finally {
        vi.useRealTimers();
      }
    });

    it('starts the wait again when new words arrive', async () => {
      vi.useFakeTimers();
      try {
        const session = createSession();
        const { container } = renderPanel(vi.fn(), { session, sessions: [session], isRunning: true });
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        const grown = { ...session, messages: [{ ...session.messages[0]!, content: 'Plan ready. Still reading.' }], updatedAt: Date.now() };
        act(() => {
          root?.render(
            <AgentPanel
              session={grown}
              sessions={[grown]}
              isRunning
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
            />,
          );
        });
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(container.textContent).not.toContain('taking a while');
        await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
        expect(container.textContent).toContain('The model is taking a while');
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
