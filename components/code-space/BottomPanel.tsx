'use client';

import dynamic from 'next/dynamic';
import { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle2,
  MessageCircle,
  TerminalSquare,
  Trash2,
} from 'lucide-react';
import type { CodeSpaceAgentSession, CodeSpaceBottomTab } from '@/lib/code-space/core';
const CodeSpaceTerminal = dynamic(
  () => import('@/components/code-space/CodeSpaceTerminal').then((mod) => mod.CodeSpaceTerminal),
  { ssr: false },
);

interface BottomPanelProps {
  activeSession: CodeSpaceAgentSession | null;
  bottomActiveTab: CodeSpaceBottomTab;
  error: string | null;
  minimapEnabled: boolean;
  onToggleMinimap: () => void;
  wordWrap: boolean;
  onToggleWordWrap: () => void;
  onTabChange: (tab: CodeSpaceBottomTab) => void;
  onHide: () => void;
  projectName: string;
  projectRoot?: string;
}

interface ProblemEntry {
  id: string;
  source: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  timestamp?: number;
}

const TAB_META: Record<CodeSpaceBottomTab, { label: string; icon: typeof AlertCircle }> = {
  problems: { label: 'Problems', icon: AlertTriangle },
  output: { label: 'Output', icon: TerminalSquare },
  debug: { label: 'Console', icon: MessageCircle },
  terminal: { label: 'Terminal', icon: TerminalSquare },
};

const severityOrder: Record<ProblemEntry['severity'], number> = {
  error: 0,
  warning: 1,
  info: 2,
};

const EMPTY_PLACEHOLDER = 'No events yet — run a prompt, tool, or command to fill this area.';

function entrySignature(parts: Array<string | number | boolean | null | undefined>): string {
  return parts.map((part) => String(part ?? '')).join('|');
}

// Motivation vs Logic: Align the bottom console with Cursor's Problems/Output/Debug/Terminal workflow so
// each tab surface real diagnostics, logs, and terminal output instead of a single catch-all stream.
export function BottomPanel({
  activeSession,
  bottomActiveTab,
  error,
  minimapEnabled,
  onToggleMinimap,
  wordWrap,
  onToggleWordWrap,
  onTabChange,
  onHide,
  projectRoot,
}: BottomPanelProps) {
  const [clearedSignatures, setClearedSignatures] = useState<{
    problems: Set<string>;
    output: Set<string>;
    debug: Set<string>;
    workspaceError: string | null;
  }>({
    problems: new Set(),
    output: new Set(),
    debug: new Set(),
    workspaceError: null,
  });
  const toolCalls = activeSession?.toolCalls ?? [];
  const verificationResults = activeSession?.verificationResults ?? [];
  const plan = activeSession?.plan ?? [];
  const todos = activeSession?.todos ?? [];
  const debugMessages = activeSession?.messages ?? [];

  const problems = useMemo<Array<ProblemEntry & { signature: string }>>(() => {
    const entries: ProblemEntry[] = [];
    if (error) {
      entries.push({
        id: 'workspace-error',
        source: 'Workspace',
        severity: 'error',
        message: error,
      });
    }
    toolCalls
      .filter((call) => call.status === 'error')
      .forEach((call) => {
        entries.push({
          id: call.id,
          source: call.name,
          severity: 'error',
          message: call.summary,
          timestamp: call.updatedAt,
        });
      });
    verificationResults.forEach((result) => {
      entries.push({
        id: result.id,
        source: result.command,
        severity: result.status === 'failed' ? 'error' : 'info',
        message: result.output,
      });
    });
    todos
      .filter((todo) => !todo.done)
      .forEach((todo) => {
        entries.push({
          id: todo.id,
          source: 'Plan',
          severity: 'warning',
          message: `Pending: ${todo.text}`,
          });
      });
    entries.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
    return entries.map((entry) => ({
      ...entry,
      signature: entrySignature([entry.id, entry.source, entry.severity, entry.message]),
    }));
  }, [error, toolCalls, verificationResults, todos]);

  const visibleWorkspaceError = error && error !== clearedSignatures.workspaceError ? error : null;
  const visibleProblems = useMemo(
    () =>
      problems.filter((problem) => !clearedSignatures.problems.has(problem.signature)).filter((problem) => {
        if (problem.source !== 'Workspace') return true;
        return visibleWorkspaceError === problem.message;
      }),
    [clearedSignatures.problems, problems, visibleWorkspaceError],
  );
  const visibleOutput = useMemo(
    () =>
      toolCalls.filter((call) => !clearedSignatures.output.has(entrySignature([call.id, call.status, call.summary]))),
    [clearedSignatures.output, toolCalls],
  );
  const visibleDebug = useMemo(() => {
    const visiblePlan = plan
      .map((step, index) => ({
        id: entrySignature(['plan', index, step]),
        signature: entrySignature(['plan', index, step]),
        step,
      }))
      .filter((entry) => !clearedSignatures.debug.has(entry.signature));
    const visibleTodos = todos
      .map((todo) => ({
        id: entrySignature(['todo', todo.id, todo.text, todo.done]),
        signature: entrySignature(['todo', todo.id, todo.text, todo.done]),
        todo,
      }))
      .filter((entry) => !clearedSignatures.debug.has(entry.signature));
    const visibleMessages = debugMessages
      .map((message) => ({
        id: entrySignature(['message', message.id, message.role, message.content]),
        signature: entrySignature(['message', message.id, message.role, message.content]),
        message,
      }))
      .filter((entry) => !clearedSignatures.debug.has(entry.signature));
    return { visiblePlan, visibleTodos, visibleMessages };
  }, [clearedSignatures.debug, debugMessages, plan, todos]);

  const problemsCount = visibleProblems.length;
  const outputCount = visibleOutput.length;
  const debugCount = visibleDebug.visiblePlan.length + visibleDebug.visibleTodos.length + visibleDebug.visibleMessages.length;
  const terminalCount = projectRoot ? 1 : 0;

  const handleClearLogs = () => {
    setClearedSignatures((current) => {
      const nextProblems = new Set(current.problems);
      const nextOutput = new Set(current.output);
      const nextDebug = new Set(current.debug);

      for (const problem of visibleProblems) nextProblems.add(problem.signature);
      for (const call of visibleOutput) nextOutput.add(entrySignature([call.id, call.status, call.summary]));
      for (const entry of visibleDebug.visiblePlan) nextDebug.add(entry.signature);
      for (const entry of visibleDebug.visibleTodos) nextDebug.add(entry.signature);
      for (const entry of visibleDebug.visibleMessages) nextDebug.add(entry.signature);

      return {
        problems: nextProblems,
        output: nextOutput,
        debug: nextDebug,
        workspaceError: visibleWorkspaceError ?? current.workspaceError,
      };
    });
  };

  const renderTabContent = () => {
    if (bottomActiveTab === 'problems') {
      return visibleProblems.length ? (
        <div className="space-y-2 text-sm">
          {visibleProblems.map((problem) => (
            <div
              key={problem.id}
              className="flex items-center justify-between rounded border border-ink-700 bg-ink-950 p-2"
            >
              <div>
                <div className="flex items-center gap-2 text-[13px] font-semibold text-ink-300">
                  {problem.severity === 'error' ? (
                    <AlertCircle size={12} className="text-danger" />
                  ) : (
                    <CheckCircle2 size={12} className="text-accent-cool" />
                  )}
                  <span>{problem.source}</span>
                </div>
                <p className="text-[13px] text-ink-200">{problem.message}</p>
              </div>
              <span className="text-[13px] text-ink-400">
                {problem.timestamp ? new Date(problem.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-[13px] text-ink-400">{EMPTY_PLACEHOLDER}</div>
      );
    }
    if (bottomActiveTab === 'output') {
      return visibleOutput.length ? (
        <div className="space-y-2 text-[13px]">
          {visibleOutput.map((call) => (
            <div key={call.id} className="rounded border border-ink-700 bg-ink-950 p-2">
              <div className="flex items-center justify-between gap-2 text-[13px]">
                <div className="flex flex-wrap items-center gap-2 font-semibold text-accent">
                  <span className={`rounded-full px-2 py-0.5 text-[13px] ${call.status === 'error' ? 'bg-danger text-danger' : 'bg-accent-cool/15 text-accent-cool'}`}>
                    {call.status.toUpperCase()}
                  </span>
                  <span>{call.name}</span>
                </div>
                <span className="text-[13px] text-ink-500">
                  {new Date(call.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <p className="mt-1 text-[13px] text-ink-200">{call.summary}</p>
              {(call.input !== undefined || call.output !== undefined) && (
                <div className="mt-2 space-y-1 text-[13px] text-ink-400">
                  {call.input !== undefined && (
                    <details className="rounded border border-ink-700 bg-ink-900 p-2">
                      <summary className="cursor-pointer">Input</summary>
                      <pre className="whitespace-pre-wrap text-[13px] text-ink-200">
                        {JSON.stringify(call.input, null, 2)}
                      </pre>
                    </details>
                  )}
                  {call.output !== undefined && (
                    <details className="rounded border border-ink-700 bg-ink-900 p-2">
                      <summary className="cursor-pointer">Output</summary>
                      <pre className="whitespace-pre-wrap text-[13px] text-ink-200">
                        {JSON.stringify(call.output, null, 2)}
                      </pre>
                    </details>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="text-[13px] text-ink-400">No output yet. {EMPTY_PLACEHOLDER}</div>
      );
    }
    if (bottomActiveTab === 'debug') {
      return (
        <div className="space-y-3 text-[13px]">
          <section>
            <div className="flex items-center justify-between text-[13px] text-ink-500">
              <span>Plan</span>
              <span>{visibleDebug.visiblePlan.length} step{visibleDebug.visiblePlan.length === 1 ? '' : 's'}</span>
            </div>
            {visibleDebug.visiblePlan.length ? (
              <ol className="mt-1 space-y-1 pl-4 text-ink-200">
                {visibleDebug.visiblePlan.map((entry) => (
                  <li key={entry.id} className="marker:text-ink-500">
                    {entry.step}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-1 text-ink-400">Add a prompt to start building a plan.</p>
            )}
          </section>
          <section>
            <div className="flex items-center justify-between text-[13px] text-ink-500">
              <span>Todos</span>
              <span>{visibleDebug.visibleTodos.filter((entry) => !entry.todo.done).length} active</span>
            </div>
            {visibleDebug.visibleTodos.length ? (
              <div className="mt-1 space-y-1 text-ink-200">
                {visibleDebug.visibleTodos.map((entry) => (
                  <div key={entry.id} className="flex items-center gap-2 text-[13px]">
                    <span className={`h-3 w-3 rounded-full border ${entry.todo.done ? 'border-accent-cool bg-accent-cool' : 'border-ink-700'}`} />
                    <span className={entry.todo.done ? 'text-ink-500' : 'text-ink-200'}>{entry.todo.text}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-ink-400">Lifecycle tasks appear once you submit a prompt.</p>
            )}
          </section>
          <section>
            <div className="flex items-center justify-between text-[13px] text-ink-500">
              <span>Messages</span>
              <span>{visibleDebug.visibleMessages.length}</span>
            </div>
            {visibleDebug.visibleMessages.length ? (
              <div className="mt-1 space-y-2 max-h-[120px] overflow-y-auto">
                {visibleDebug.visibleMessages.map((entry) => (
                  <div key={entry.id} className="rounded border border-ink-700 bg-ink-950 p-2">
                    <div className="flex items-center justify-between text-[13px] text-ink-500">
                      <div className="flex items-center gap-2">
                        {entry.message.role === 'assistant' ? (
                          <Bot size={12} className="text-accent" />
                        ) : (
                          <MessageCircle size={12} className="text-accent" />
                        )}
                        <span className="">{entry.message.role}</span>
                      </div>
                      <span>{new Date(entry.message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                    <p className="mt-1 text-[13px] text-ink-200">{entry.message.content}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-ink-400">{EMPTY_PLACEHOLDER}</p>
            )}
          </section>
        </div>
      );
    }
    return <CodeSpaceTerminal projectRoot={projectRoot} active={bottomActiveTab === 'terminal'} />;
  };

  return (
    <div className="h-52 border-t border-ink-700 bg-ink-900">
      {/* Scrolls sideways when the editor column is narrow, so the buttons never spill over the agent panel. */}
      <div className="flex h-9 items-center justify-between gap-3 overflow-x-auto overflow-y-hidden border-b border-ink-700 px-3 [scrollbar-width:none]">
        <div className="flex shrink-0 items-center gap-1.5">
          {Object.entries(TAB_META).map(([id, { label, icon: Icon }]) => {
            const tabId = id as CodeSpaceBottomTab;
            const count =
              tabId === 'problems'
                ? problemsCount
                : tabId === 'output'
                ? outputCount
                : tabId === 'debug'
                ? debugCount
                : terminalCount;
            return (
              <button
                key={tabId}
                type="button"
                onClick={() => onTabChange(tabId)}
                aria-pressed={bottomActiveTab === tabId}
                className={`flex items-center gap-1 rounded px-2 py-0.5 text-[13px] font-semibold tracking-normal transition ${
                  bottomActiveTab === tabId
                    ? 'bg-ink-900 text-ink-100'
                    : 'text-ink-400 hover:text-ink-100'
                }`}
              >
                {/* Root Cause vs Logic: lucide icons are React components, not plain functions, so render via JSX. */}
                <Icon
                  size={12}
                  className={bottomActiveTab === tabId ? 'text-ink-100' : 'text-ink-400'}
                />
                <span className="whitespace-nowrap">
                  {label}
                  <span className="ml-1 text-[13px] text-ink-500">({count})</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 text-[13px] text-ink-400">
          <span className="rounded-full border border-ink-700 px-2 py-0.5 text-[13px]">{activeSession?.status ?? 'idle'}</span>
          <button
            type="button"
            onClick={handleClearLogs}
            disabled={!visibleProblems.length && !visibleOutput.length && !visibleDebug.visiblePlan.length && !visibleDebug.visibleTodos.length && !visibleDebug.visibleMessages.length && !visibleWorkspaceError}
            className="rounded border border-ink-700 px-2 py-0.5 text-[13px] text-ink-400 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-40"
            title="Clear Problems, Output, and Console logs"
            aria-label="Clear Problems, Output, and Console logs"
          >
            <span className="inline-flex items-center gap-1">
              <Trash2 size={10} />
              Clear
            </span>
          </button>
          <button type="button" onClick={onToggleMinimap} className="rounded border border-ink-700 px-2 py-0.5 text-[13px] text-ink-400 hover:text-ink-100">
            Minimap {minimapEnabled ? 'On' : 'Off'}
          </button>
          <button type="button" onClick={onToggleWordWrap} className="rounded border border-ink-700 px-2 py-0.5 text-[13px] text-ink-400 hover:text-ink-100">
            Wrap {wordWrap ? 'On' : 'Off'}
          </button>
          <button type="button" onClick={onHide} className="rounded border border-ink-700 px-2 py-0.5 text-[13px] text-ink-400 hover:text-ink-100">
            Hide
          </button>
        </div>
      </div>
      <div
        className={`h-[calc(100%-2.25rem)] text-[13px] text-ink-200 ${
          bottomActiveTab === 'terminal' ? 'min-h-0 overflow-hidden p-1' : 'overflow-auto p-3'
        }`}
      >
        {renderTabContent()}
      </div>
    </div>
  );
}
