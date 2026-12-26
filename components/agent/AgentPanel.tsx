'use client';

import { providerRunFields } from '@/components/settings/providerCatalog';
import { ModelRow, useModelBlocked } from '@/components/settings/ModelRow';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Sparkles } from 'lucide-react';
import { Button } from '@/components/ui';
import { useDiagramStore } from '@/lib/state/store';
import { readUiPreference } from '@/lib/state/uiPreferences';
import { DIAGRAM_AGENT_STAGES } from '@/lib/agent/diagram/stages';
import {
  abortGenerationRun,
  beginGenerationRun,
  commitGenerationResult,
  getGenerationRun,
  patchGenerationRun,
  useGenerationRun,
} from '@/lib/state/generationRuntime';
import { RepoInput } from './RepoInput';
import { repoName, repoTarget, scanKey } from '@/components/agent/repoTarget';
import type { RepoSourceConfig } from '@/lib/agent/repo/repoTypes';
import { DIAGRAM_KIND_LABEL, DiagramTypePicker } from './DiagramTypePicker';
import { FocusPromptBox } from './FocusPromptBox';
import { QuickModeToggle } from './QuickModeToggle';
import { AnalysisAnimation } from './AnalysisAnimation';
import { readAgentStream, readErrorMessage, type AgentStreamEvent } from './streamEvents';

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
  // The last scan is kept across visits; the hydrated folder decides whether it still applies.
  const [scan, setScan] = useState(() => readUiPreference('repoScan') ?? null);
  const [repoSource, setRepoSource] = useState<RepoSourceConfig>({ sourceType: 'local', repoPath: '', authMode: 'none' });

  const target = repoTarget(repoSource, rootPath);
  const modelBlocked = useModelBlocked();

  const onStart = async () => {
    if (!target) {
      pushLog({ stage: 'init', level: 'error', message: 'Choose a folder or a repository first' });
      return;
    }
    const sessionId = `s-${Date.now()}`;
    const projectName = repoName(target);
    startAgent(sessionId);
    setInstructionMarkdown('');
    let sawResult = false;
    let sawFailure = false;
    let commitPromise: Promise<void> | null = null;

    // The page moves to the diagram only if the person is still here: they may have gone to look at something else meanwhile.
    const startedOn = window.location.pathname;
    const ac = beginGenerationRun({ id: sessionId, kind: 'single', projectName });

    try {
      const res = await fetch('/api/agent/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...providerRunFields(provider),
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
        patchGenerationRun({ status: 'cancelled', terminalState: { status: 'cancelled', message: 'Stopped. Nothing was saved.' } });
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
          const source = ev.sourceRoot ? { root: ev.sourceRoot, commit: ev.sourceCommit ?? null, lines: ev.sourceLines, trust: ev.trust } : undefined;
          await commitGenerationResult({ name: projectName, dsl: ev.dsl, instructionMarkdown, source });
          setMode('editor');
          if (window.location.pathname === startedOn) router.push('/diagram');
        })();
      } else if (ev.type === 'done') {
        setAgentStage(null);
        patchGenerationRun({ stage: null });
      }
    }
  };

  const showAnimation =
    Boolean(singleRun && (singleRun.status === 'running' || singleRun.terminalState));

  const modelFlags = [quickMode && 'Quick', maxMode && 'Every file', instructionMode && 'Guide'].filter(Boolean);
  return (
    <>
      <div className="space-y-4">
        <RepoInput
          maxMode={maxMode}
          onMaxModeChange={setMaxMode}
          instructionMode={instructionMode}
          onInstructionModeChange={setInstructionMode}
          onConfigChange={(path, ignored, source) => {
            setRootPath(path);
            setIgnoredFolders(ignored);
            setRepoSource(source);
            setScan((prev) => (prev?.key === scanKey(path, ignored, source) ? prev : null));
          }}
          onScan={(path, result, ignored, source) => {
            setRootPath(path);
            setIgnoredFolders(ignored);
            setRepoSource(source);
            setScan({ key: scanKey(path, ignored, source), resolved: result.resolved, fileCount: result.fileCount });
          }}
        />

        <details className="group border-t border-ink-700 pt-4">
          <summary className="ui-target flex min-h-9 cursor-pointer list-none items-center justify-between text-sm text-ink-200">
            More options
            <span className="text-[13px] text-ink-400 group-open:hidden">{DIAGRAM_KIND_LABEL[kind] ?? kind} · {focus ? 'focus set' : 'no focus'}</span>
          </summary>
          <div className="mt-4 space-y-4">
            <DiagramTypePicker />
            <FocusPromptBox />
            <QuickModeToggle />
          </div>
        </details>

        <ModelRow />

        <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t border-accent/20 bg-ink-900/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
          <div className="min-w-0 text-[13px] text-ink-400">
            {scan ? (
              <>
                <span className="break-all font-mono text-ink-200">{scan.resolved}</span> · {scan.fileCount} files
                {ignoredFolders.length ? ` · ${ignoredFolders.length} ignored` : ''}
                {modelFlags.length ? ` · ${modelFlags.join(' · ')}` : ''}
              </>
            ) : target ? (
              <span className="break-all font-mono text-ink-200">{target}</span>
            ) : (
              'Choose a folder or a repository'
            )}
          </div>
          <Button
            tone="go"
            filled
            icon={Sparkles}
            busy={agentRunning || singleRun?.status === 'running'}
            disabled={!target || modelBlocked || agentRunning || singleRun?.status === 'running'}
            onClick={onStart}
          >
            {agentRunning || singleRun?.status === 'running' ? 'Generating' : 'Generate diagram'}
          </Button>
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
            { id: 'compile', label: 'Compiling diagram' },
            { id: 'validate-dsl', label: 'Validating syntax' },
            ...(instructionMode ? [{ id: 'instruction', label: 'Writing the guide' }] : []),
          ]}
        />
      )}
    </>
  );
}
