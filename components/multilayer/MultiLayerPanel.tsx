'use client';

import { providerRunFields } from '@/components/settings/providerCatalog';
import { ModelRow, useModelBlocked } from '@/components/settings/ModelRow';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Layers3 } from 'lucide-react';
import { Button } from '@/components/ui';
import { useDiagramStore, type MultiLayerOutput } from '@/lib/state/store';
import { readUiPreference } from '@/lib/state/uiPreferences';
import {
  abortGenerationRun,
  beginGenerationRun,
  commitGenerationResult,
  getGenerationRun,
  patchGenerationRun,
  useGenerationRun,
} from '@/lib/state/generationRuntime';
import { RepoInput } from '@/components/agent/RepoInput';
import { repoName, repoTarget, scanKey } from '@/components/agent/repoTarget';
import type { RepoSourceConfig } from '@/lib/agent/repo/repoTypes';
import { FocusPromptBox } from '@/components/agent/FocusPromptBox';
import { QuickModeToggle } from '@/components/agent/QuickModeToggle';
import { AnalysisAnimation } from '@/components/agent/AnalysisAnimation';
import { readAgentStream, readErrorMessage, type AgentStreamEvent } from '@/components/agent/streamEvents';

export function MultiLayerPanel() {
  const provider = useDiagramStore((s) => s.provider);
  const focus = useDiagramStore((s) => s.focusPrompt);
  const quickMode = useDiagramStore((s) => s.quickMode);
  const maxMode = useDiagramStore((s) => s.maxMode);
  const instructionMode = useDiagramStore((s) => s.instructionMode);
  const setMaxMode = useDiagramStore((s) => s.setMaxMode);
  const setInstructionMode = useDiagramStore((s) => s.setInstructionMode);
  const setInstructionMarkdown = useDiagramStore((s) => s.setInstructionMarkdown);
  const setMode = useDiagramStore((s) => s.setMode);
  const setMultiLayer = useDiagramStore((s) => s.setMultiLayer);
  const setActiveLayer = useDiagramStore((s) => s.setActiveLayer);
  const setAgentStage = useDiagramStore((s) => s.setAgentStage);
  const pushLog = useDiagramStore((s) => s.pushAgentLog);
  const startAgent = useDiagramStore((s) => s.startAgent);
  const stopAgent = useDiagramStore((s) => s.stopAgent);
  const agentRunning = useDiagramStore((s) => s.agentRunning);
  const clearOverrides = useDiagramStore((s) => s.clearOverrides);
  const run = useGenerationRun();
  const multiRun = run?.kind === 'multilayer' ? run : null;
  const router = useRouter();

  const [rootPath, setRootPath] = useState('');
  const [ignoredFolders, setIgnoredFolders] = useState<string[]>([]);
  // The last scan is kept across visits; the hydrated folder decides whether it still applies.
  const [scanInfo, setScanInfo] = useState(() => readUiPreference('repoScan') ?? null);
  const [repoSource, setRepoSource] = useState<RepoSourceConfig>({ sourceType: 'local', repoPath: '', authMode: 'none' });

  const target = repoTarget(repoSource, rootPath);
  const modelBlocked = useModelBlocked();

  const onStart = async () => {
    if (!target) {
      pushLog({ stage: 'init', level: 'error', message: 'Choose a folder or a repository first' });
      return;
    }
    const sessionId = `ml-${Date.now()}`;
    const projectName = repoName(target);
    startAgent(sessionId);
    // The current layers stay on screen until a new set arrives, so a failed or stopped run leaves nothing lost.
    let sawResult = false;
    let sawFailure = false;
    let commitPromise: Promise<void> | null = null;

    // The page moves to the diagram only if the person is still here: they may have gone to look at something else meanwhile.
    const startedOn = window.location.pathname;
    const ac = beginGenerationRun({ id: sessionId, kind: 'multilayer', projectName });

    try {
      const res = await fetch('/api/agent/multilayer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...providerRunFields(provider),
            rootPath,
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
          terminalState: { status: 'failed', message: 'Analysis ended before layered diagrams were produced.' },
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
        if (ev.message) pushLog({ stage: ev.stage, level: 'info', message: `${ev.status}: ${ev.message}` });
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
      } else if (ev.type === 'result-multilayer') {
        sawResult = true;
        const instructionMarkdown = ev.instructionMarkdown ?? '';
        setInstructionMarkdown(instructionMarkdown);
        const out = ev.output as MultiLayerOutput;
        setMultiLayer(out);
        clearOverrides();
        setActiveLayer('overview');
        commitPromise = (async () => {
          await commitGenerationResult({
            name: projectName,
            dsl: out.overview.dsl,
            multiLayer: out,
            instructionMarkdown,
          });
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
    Boolean(multiRun && (multiRun.status === 'running' || multiRun.terminalState));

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
            setScanInfo((prev) => (prev?.key === scanKey(path, ignored, source) ? prev : null));
          }}
          onScan={(path, info, ignored, source) => {
            setRootPath(path);
            setIgnoredFolders(ignored);
            setRepoSource(source);
            setScanInfo({ key: scanKey(path, ignored, source), resolved: info.resolved, fileCount: info.fileCount });
          }}
        />

        <p className="text-[13px] leading-5 text-ink-400">
          The agent splits the repository into <strong>3 to 10 layers</strong> and draws one overview plus a diagram per
          layer. Switch between them with the layer navigator after generation.
        </p>

        <details className="group border-t border-ink-700 pt-4">
          <summary className="ui-target flex min-h-9 cursor-pointer list-none items-center justify-between text-sm text-ink-200">
            More options
            <span className="text-[13px] text-ink-400 group-open:hidden">{focus ? 'focus set' : 'no focus'}</span>
          </summary>
          <div className="mt-4 space-y-4">
            <FocusPromptBox />
            <QuickModeToggle />
          </div>
        </details>

        <ModelRow />

        <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t border-accent/20 bg-ink-900/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
          <div className="min-w-0 text-[13px] text-ink-400">
            {scanInfo ? (
              <>
                <span className="break-all font-mono text-ink-200">{scanInfo.resolved}</span> · {scanInfo.fileCount} files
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
            icon={Layers3}
            busy={agentRunning || multiRun?.status === 'running'}
            disabled={!target || modelBlocked || agentRunning || multiRun?.status === 'running'}
            onClick={onStart}
          >
            {agentRunning || multiRun?.status === 'running' ? 'Generating' : 'Generate layered diagrams'}
          </Button>
        </div>
      </div>

      {showAnimation && (
        <AnalysisAnimation
          retryNotice={multiRun?.retryNotice}
          counters={multiRun?.counters ?? {}}
          onCancel={abortGenerationRun}
          onDismiss={() => patchGenerationRun({ terminalState: null })}
          terminalState={multiRun?.terminalState}
          stages={[
            { id: 'validate', label: 'Key' },
            { id: 'scan', label: 'Scan' },
            { id: 'classify', label: 'Pick files' },
            { id: 'context', label: 'Read docs' },
            { id: 'summarize', label: 'Summarise' },
            { id: 'layers', label: 'Layers' },
            { id: 'overview', label: 'Overview' },
            { id: 'sub-plans', label: 'Layer diagrams' },
            ...(instructionMode ? [{ id: 'instruction', label: 'Guide' }] : []),
          ]}
        />
      )}
    </>
  );
}
