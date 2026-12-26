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
  Eraser,
  LoaderCircle,
} from 'lucide-react';
import { IconButton, Segmented } from '@/components/ui';
import type { CodeSpaceAgentSession, CodeSpaceBottomTab } from '@/lib/code-space/core';
const CodeSpaceTerminal = dynamic(
  () => import('@/components/code-space/CodeSpaceTerminal').then((mod) => mod.CodeSpaceTerminal),
  { ssr: false },
);

interface BottomPanelProps {
  activeSession: CodeSpaceAgentSession | null;
  bottomActiveTab: CodeSpaceBottomTab;
  error: string | null;
  onTabChange: (tab: CodeSpaceBottomTab) => void;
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
  debug: { label: 'Log', icon: MessageCircle },
  terminal: { label: 'Terminal', icon: TerminalSquare },
};

const TABS: CodeSpaceBottomTab[] = ['terminal', 'problems', 'output', 'debug'];

const severityOrder: Record<ProblemEntry['severity'], number> = {
  error: 0,
  warning: 1,
  info: 2,
};

const EMPTY_PLACEHOLDER = 'Nothing here yet. It fills as the agent works.';

function entrySignature(parts: Array<string | number | boolean | null | undefined>): string {
  return parts.map((part) => String(part ?? '')).join('|');
}

// Motivation vs Logic: Align the bottom console with Cursor's Problems/Output/Debug/Terminal workflow so
// each tab surface real diagnostics, logs, and terminal output instead of a single catch-all stream.
export function BottomPanel({
  activeSession,
  bottomActiveTab,
  error,
  onTabChange,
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
        <ul className="-m-3 divide-y divide-ink-700">
          {visibleProblems.map((problem) => (
            <li key={problem.id} className="flex items-start gap-2 px-3 py-2">
              {problem.severity === 'error' ? <AlertCircle size={16} role="img" aria-label="Error" className="mt-0.5 shrink-0 text-danger" /> : <CheckCircle2 size={16} role="img" aria-label="Note" className="mt-0.5 shrink-0 text-accent-cool" />}
              <span className="min-w-0 flex-1 break-words"><span className="block text-ink-400">{problem.source}</span>{problem.message}</span>
              {problem.timestamp ? <time className="shrink-0 tabular-nums text-ink-400">{new Date(problem.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time> : null}
            </li>
          ))}
        </ul>
      ) : (
        <div className="text-[13px] text-ink-400">{EMPTY_PLACEHOLDER}</div>
      );
    }
    if (bottomActiveTab === 'output') {
      return visibleOutput.length ? (
        <ul className="-m-3 divide-y divide-ink-700">
          {visibleOutput.map((call) => (
            <li key={call.id}>
              <details className="group/call">
                <summary className="ui-row flex min-h-9 cursor-pointer items-center gap-2 px-3 text-[13px] hover:bg-ink-800">
                  {call.status === 'error' ? <AlertCircle size={16} role="img" aria-label="Failed" className="shrink-0 text-danger" /> : call.status === 'success' ? <CheckCircle2 size={16} role="img" aria-label="Done" className="shrink-0 text-accent-cool" /> : <LoaderCircle size={16} role="img" aria-label="Running" className="shrink-0 text-accent motion-safe:animate-spin" />}
                  <span className="shrink-0 font-mono text-ink-100">{call.name}</span>
                  <span className="min-w-0 truncate text-ink-400">{call.summary}</span>
                  <time className="ml-auto shrink-0 tabular-nums text-ink-400">{new Date(call.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                </summary>
                <div className="space-y-2 bg-ink-950 px-3 py-2">
                  {([['Input', call.input], ['Output', call.output]] as const).map(([name, value]) => value !== undefined && (
                    <div key={name}>
                      <p className="text-ink-400">{name}</p>
                      <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-mono text-ink-200 [overflow-wrap:anywhere]">{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
                    </div>
                  ))}
                </div>
              </details>
            </li>
          ))}
        </ul>
      ) : (
        <div className="text-[13px] text-ink-400">{EMPTY_PLACEHOLDER}</div>
      );
    }
    if (bottomActiveTab === 'debug') {
      return (
        <div className="space-y-3 text-[13px]">
          <section>
            <div className="flex items-center justify-between text-[13px] text-ink-400">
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
            <div className="flex items-center justify-between text-[13px] text-ink-400">
              <span>Todos</span>
              <span>{visibleDebug.visibleTodos.filter((entry) => !entry.todo.done).length} active</span>
            </div>
            {visibleDebug.visibleTodos.length ? (
              <div className="mt-1 space-y-1 text-ink-200">
                {visibleDebug.visibleTodos.map((entry) => (
                  <div key={entry.id} className="flex items-center gap-2 text-[13px]">
                    <span className={`h-3 w-3 rounded-full border ${entry.todo.done ? 'border-accent-cool bg-accent-cool' : 'border-ink-700'}`} />
                    <span className={entry.todo.done ? 'text-ink-400' : 'text-ink-200'}>{entry.todo.text}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-ink-400">Lifecycle tasks appear once you submit a prompt.</p>
            )}
          </section>
          <section>
            <div className="flex items-center justify-between text-[13px] text-ink-400">
              <span>Messages</span>
              <span>{visibleDebug.visibleMessages.length}</span>
            </div>
            {visibleDebug.visibleMessages.length ? (
              <div className="mt-1 space-y-2 max-h-[120px] overflow-y-auto">
                {visibleDebug.visibleMessages.map((entry) => (
                  <div key={entry.id} className="rounded border border-ink-700 bg-ink-950 p-2">
                    <div className="flex items-center justify-between text-[13px] text-ink-400">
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

  const counts: Record<CodeSpaceBottomTab, number> = { problems: problemsCount, output: outputCount, debug: debugCount, terminal: terminalCount };
  const nothingToClear = !visibleProblems.length && !visibleOutput.length && !visibleDebug.visiblePlan.length && !visibleDebug.visibleTodos.length && !visibleDebug.visibleMessages.length && !visibleWorkspaceError;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-ink-700 p-1.5">
        <Segmented
          as="tabs"
          label="Terminal and logs"
          value={bottomActiveTab}
          onChange={onTabChange}
          className="min-w-0 flex-1 [scrollbar-width:none]"
          options={TABS.map((id) => ({ id, label: TAB_META[id].label, count: id === 'problems' ? counts[id] : undefined }))}
        />
        <IconButton icon={Eraser} label="Clear problems, output and log" size="sm" disabled={nothingToClear} onClick={handleClearLogs} />
      </div>
      <div className={`min-h-0 flex-1 text-[13px] text-ink-200 ${bottomActiveTab === 'terminal' ? 'overflow-hidden p-1' : 'overflow-auto p-3'}`}>{renderTabContent()}</div>
    </div>
  );
}
