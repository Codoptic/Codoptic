'use client';

import { providerUsesCustomModel } from '@/lib/agent/utils/provider-models';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useDiagramStore } from '@/lib/state/store';
import { DIAGRAM_AGENT_STAGES } from '@/lib/agent/diagram/stages';
import {
  abortGenerationRun,
  beginGenerationRun,
  commitGenerationResult,
  getGenerationRun,
  patchGenerationRun,
  useGenerationRun,
} from '@/lib/state/generationRuntime';
import { ProviderConfig } from './ProviderConfig';
import { RepoInput } from './RepoInput';
import type { RepoSourceConfig } from '@/lib/agent/repo/repoTypes';
import { DiagramTypePicker } from './DiagramTypePicker';
import { FocusPromptBox } from './FocusPromptBox';
import { QuickModeToggle } from './QuickModeToggle';
import { AnalysisAnimation } from './AnalysisAnimation';
import { readAgentStream, readErrorMessage, type AgentStreamEvent } from './streamEvents';

interface ScanResult {
  resolved: string;
  fileCount: number;
}

export function AgentPanel() {
  const provider = useDiagramStore((s) => s.provider);
  const kind = useDiagramStore((s) => s.diagramType);
  const focus = useDiagramStore((s) => s.focusPrompt);
  const quickMode = useDiagramStore((s) => s.quickMode);
  const maxMode = useDiagramStore((s) => s.maxMode);
  const instructionMode = useDiagramStore((s) => s.instructionMode);
  const setMaxMode = useDiagramStore((s) => s.setMaxMode);
  const setInstructionMode = useDiagramStore((s) => s.setInstructionMode);
  const setInstructionMarkdown = useDiagramStore((s) => s.setInstructionMarkdown);
  const setMode = useDiagramStore((s) => s.setMode);
  const setAgentStage = useDiagramStore((s) => s.setAgentStage);
  const pushLog = useDiagramStore((s) => s.pushAgentLog);
  const startAgent = useDiagramStore((s) => s.startAgent);
  const stopAgent = useDiagramStore((s) => s.stopAgent);
  const agentRunning = useDiagramStore((s) => s.agentRunning);
  const run = useGenerationRun();
  const singleRun = run?.kind === 'single' ? run : null;
  const router = useRouter();

  const [rootPath, setRootPath] = useState<string>('');
  const [ignoredFolders, setIgnoredFolders] = useState<string[]>([]);
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [repoSource, setRepoSource] = useState<RepoSourceConfig>({ sourceType: 'local', repoPath: '', authMode: 'none' });

  const onStart = async () => {
    if (!rootPath) {
      pushLog({ stage: 'init', level: 'error', message: 'Choose a repo path first' });
      return;
    }
    const sessionId = `s-${Date.now()}`;
    const projectName = rootPath.split('/').filter(Boolean).pop() || 'diagram';
    startAgent(sessionId);
    setInstructionMarkdown('');
    let sawResult = false;
    let sawFailure = false;
    let commitPromise: Promise<void> | null = null;

    const ac = beginGenerationRun({ id: sessionId, kind: 'single', projectName });

    try {
      const res = await fetch('/api/agent/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: provider.provider,
          model:
            providerUsesCustomModel(provider.provider)
              ? provider.customModel ?? ''
              : provider.model,
          apiKey: provider.apiKey || undefined,
          endpoint: provider.endpoint || undefined,
          rootPath,
          kind,
          focus,
          ignoredFolders,
          quickMode,
          maxMode,
          instructionMode,
          source: repoSource,
        }),
        signal: ac.signal,
      });

      if (!res.ok || !res.body) {
        const message = await readErrorMessage(res);
        sawFailure = true;
        patchGenerationRun({ status: 'failed', terminalState: { status: 'failed', message } });
        pushLog({ stage: 'init', level: 'error', message });
        return;
      }

      await readAgentStream(res.body, handleEvent);
      if (commitPromise) await commitPromise;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        sawFailure = true;
        patchGenerationRun({ status: 'cancelled', terminalState: { status: 'cancelled', message: 'Cancelled' } });
        pushLog({ stage: 'init', level: 'info', message: 'Cancelled' });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        sawFailure = true;
        patchGenerationRun({ status: 'failed', terminalState: { status: 'failed', message } });
        pushLog({ stage: 'init', level: 'error', message });
      }
    } finally {
      if (!sawResult && !sawFailure && !ac.signal.aborted) {
        patchGenerationRun({
          status: 'failed',
          terminalState: { status: 'failed', message: 'Analysis ended before a diagram was produced.' },
        });
      }
      stopAgent();
    }

    function handleEvent(ev: AgentStreamEvent) {
      if (ev.type === 'stage') {
        setAgentStage(ev.stage);
        patchGenerationRun({
          stage: ev.stage,
          ...(ev.counters
            ? { counters: { ...(getGenerationRun()?.counters ?? {}), ...ev.counters } }
            : {}),
        });
        if (ev.message)
          pushLog({ stage: ev.stage, level: 'info', message: `${ev.status}: ${ev.message}` });
      } else if (ev.type === 'retry') {
        patchGenerationRun({
          retryNotice: { stage: ev.stage, attempt: ev.attempt, delayMs: ev.delayMs, reason: ev.reason },
        });
        pushLog({
          stage: ev.stage,
          level: 'warn',
          message: `retry #${ev.attempt} in ${Math.round(ev.delayMs / 1000)}s — ${ev.reason}`,
        });
      } else if (ev.type === 'log') {
        pushLog({ stage: ev.stage, level: ev.level, message: ev.message });
      } else if (ev.type === 'error') {
        sawFailure = true;
        patchGenerationRun({ status: 'failed', terminalState: { status: 'failed', message: ev.message } });
        pushLog({ stage: ev.stage, level: 'error', message: ev.message });
      } else if (ev.type === 'result') {
        sawResult = true;
        const instructionMarkdown = ev.instructionMarkdown ?? '';
        setInstructionMarkdown(instructionMarkdown);
        commitPromise = (async () => {
          const source = ev.sourceRoot ? { root: ev.sourceRoot, commit: ev.sourceCommit ?? null } : undefined;
          await commitGenerationResult({ name: projectName, dsl: ev.dsl, instructionMarkdown, source });
          setMode('editor');
          router.push('/diagram');
        })();
      } else if (ev.type === 'done') {
        setAgentStage(null);
        patchGenerationRun({ stage: null });
      }
    }
  };

  const showAnimation =
    agentRunning ||
    Boolean(singleRun && (singleRun.status === 'running' || singleRun.terminalState));

  return (
    <>
      <div className="grid h-full grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto p-4 sm:p-6 lg:grid-cols-2">
        <ProviderConfig />
        <RepoInput
          maxMode={maxMode}
          onMaxModeChange={setMaxMode}
          instructionMode={instructionMode}
          onInstructionModeChange={setInstructionMode}
          onConfigChange={(path, ignored, source) => {
            setRootPath(path);
            setIgnoredFolders(ignored);
            setRepoSource(source);
            setScan(null);
          }}
          onScan={(path, result, ignored, source) => {
            setRootPath(path);
            setIgnoredFolders(ignored);
            setRepoSource(source);
            setScan({ resolved: result.resolved, fileCount: result.fileCount });
          }}
        />
        <DiagramTypePicker />
        <FocusPromptBox />
        <QuickModeToggle />
        <div className="col-span-full flex items-center justify-between gap-2 rounded-xl border border-accent/15 bg-black/42 p-4">
          <div className="text-xs text-ink-400">
            {scan ? (
              <>
                Ready to analyze <span className="font-mono text-ink-200">{scan.resolved}</span> ({scan.fileCount} files)
                {ignoredFolders.length ? ` · ${ignoredFolders.length} ignored folder${ignoredFolders.length === 1 ? '' : 's'}` : ''}
                {' · '}
                <span className="capitalize">{kind}</span>
                {' · '}
                <span>
                  {provider.provider}/
                  {(provider.provider === 'foundry' ||
                    provider.provider === 'deepseek' ||
                    provider.provider === 'nvidia' ||
                    provider.provider === 'openrouter'
                    ? provider.customModel ?? '?'
                    : provider.model)}
                </span>
                {quickMode ? <> · <span className="text-accent">Quick Mode</span></> : null}
                {maxMode ? <> · <span className="text-coral">MAX</span></> : null}
                {instructionMode ? <> · <span className="text-accent">Document Mode</span></> : null}
              </>
            ) : (
              'Configure provider + preview repo to enable analysis'
            )}
          </div>
          <button
            disabled={!scan || agentRunning || singleRun?.status === 'running'}
            onClick={onStart}
            className="rounded-md border border-accent/50 bg-accent/20 px-4 py-2 text-sm text-accent hover:bg-accent/30 disabled:opacity-50"
          >
            {agentRunning || singleRun?.status === 'running' ? 'Analyzing…' : 'Generate diagram'}
          </button>
        </div>
      </div>

      {showAnimation && (
        <AnalysisAnimation
          retryNotice={singleRun?.retryNotice}
          counters={singleRun?.counters ?? {}}
          onCancel={abortGenerationRun}
          onDismiss={() => patchGenerationRun({ terminalState: null })}
          terminalState={singleRun?.terminalState}
          stages={!quickMode && !instructionMode ? DIAGRAM_AGENT_STAGES : [
            { id: 'validate', label: 'Validating credentials' },
            { id: 'scan', label: 'Scanning repository' },
            { id: 'classify', label: 'Selecting relevant files' },
            { id: 'context', label: 'Reading docs + import graph' },
            { id: 'summarize', label: 'Summarizing modules' },
            { id: 'subsystem', label: 'Discovering subsystems' },
            { id: 'plan', label: 'Generating diagram plan' },
            { id: 'compile', label: 'Compiling DSL' },
            { id: 'validate-dsl', label: 'Validating syntax' },
            ...(instructionMode ? [{ id: 'instruction', label: 'Writing Document Mode guide' }] : []),
          ]}
        />
      )}
    </>
  );
}
