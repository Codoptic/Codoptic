'use client';

import { useEffect, useState } from 'react';
import { Check, Square, X } from 'lucide-react';
import { Button, Dialog, IconButton } from '@/components/ui';
import { SLOW_REPLY_MS } from '@/components/code-space/workspace/runStatus';
import { useDiagramStore } from '@/lib/state/store';

const DEFAULT_STAGES: Array<{ id: string; label: string }> = [
  { id: 'validate', label: 'Validating credentials' },
  { id: 'scan', label: 'Scanning repository' },
  { id: 'classify', label: 'Selecting relevant files' },
  { id: 'context', label: 'Reading docs + import graph' },
  { id: 'summarize', label: 'Summarizing modules' },
  { id: 'subsystem', label: 'Discovering subsystems' },
  { id: 'plan', label: 'Generating diagram plan' },
  { id: 'compile', label: 'Compiling DSL' },
  { id: 'validate-dsl', label: 'Validating syntax' },
];

interface Props {
  retryNotice?: { stage: string; attempt: number; delayMs: number; reason: string } | null;
  counters?: Record<string, number>;
  onCancel?: () => void;
  onDismiss?: () => void;
  terminalState?: { status: 'failed' | 'cancelled'; message: string } | null;
  stages?: Array<{ id: string; label: string }>;
  /** Override the running title shown while the pipeline is active */
  title?: string;
}

export function AnalysisAnimation({ retryNotice, counters, onCancel, onDismiss, terminalState, stages = DEFAULT_STAGES, title = 'Analyzing repository' }: Props) {
  const stage = useDiagramStore((s) => s.agentStage);
  const log = useDiagramStore((s) => s.agentLog);
  const [elapsed, setElapsed] = useState(0);
  const [takingAWhile, setTakingAWhile] = useState(false);

  const ended = Boolean(terminalState);
  useEffect(() => {
    if (ended) return;
    const start = Date.now();
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(t);
  }, [ended]);

  // The run clears its stage when it ends. The furthest one stays, so a failure shows where it happened.
  const [reached, setReached] = useState(-1);
  const current = stages.findIndex((s) => s.id === stage);
  if (current >= 0 && current !== reached) setReached(current);
  const activeIdx = current >= 0 ? current : reached;
  const latest = log.findLast((entry) => entry.level === 'info')?.message;
  const isTerminal = terminalState !== null && terminalState !== undefined;
  const progress = `${stage ?? ''}:${latest ?? ''}:${retryNotice?.stage ?? ''}:${retryNotice?.attempt ?? ''}`;
  useEffect(() => {
    setTakingAWhile(false);
    if (ended) return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [ended, progress]);
  const estimatedTokens = (() => {
    if (typeof counters?.estimatedTokens === 'number') return counters.estimatedTokens;
    if (stage === 'scan') {
      const files = counters?.files ?? 0;
      return files > 0 ? Math.round(files * 120) : 0;
    }
    if (stage === 'summarize') {
      const done = counters?.done ?? 0;
      const total = counters?.total ?? counters?.selected ?? 0;
      if (total <= 0) return 0;
      const avgPerFile = 1_300;
      return Math.round(Math.max(done, 1) * avgPerFile);
    }
    if (stage === 'plan' || stage === 'subsystem' || stage === 'layers' || stage === 'compile' || stage === 'validate-dsl') {
      const selected = counters?.selected ?? counters?.total ?? 0;
      return selected > 0 ? Math.round(selected * 350) : 0;
    }
    if (stage === 'overview') {
      const selected = counters?.selected ?? counters?.total ?? 0;
      const layers = counters?.layers ?? 1;
      return Math.round((selected * 180) + (layers * 900));
    }
    if (stage === 'sub-plans' || stage === 'layer-plan') {
      const selected = counters?.selected ?? counters?.total ?? 0;
      const layers = Math.max(1, counters?.layers ?? 1);
      return Math.round((selected * 300) + (layers * 2_200));
    }
    if (stage === 'instruction') {
      const selected = counters?.selected ?? counters?.total ?? counters?.done ?? 0;
      const batches = counters?.instructionBatches ?? 1;
      const completedBatches = counters?.instructionDone ?? 0;
      const completedRatio = batches > 0 ? Math.max(1, completedBatches) / batches : 1;
      return Math.round((selected * 950 * completedRatio) + (batches * 2_500));
    }
    return 0;
  })();

  return (
    // Escape and a press outside close it once it has ended. While it runs they do nothing: only Stop ends the work.
    <Dialog bare title={title} onClose={() => isTerminal && onDismiss?.()}>
      <div className="p-5">
        <p role="status" className="sr-only">{isTerminal ? '' : (stages[activeIdx]?.label ?? '')}</p>
        <div className="mb-4 flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-ink-100">
              {terminalState?.status === 'failed'
                ? 'Analysis failed'
                : terminalState?.status === 'cancelled'
                  ? 'Analysis cancelled'
                  : title}
            </div>
            <div className="text-[13px] text-ink-400">
              {isTerminal ? 'It stopped at the marked step.' : `${elapsed} s so far`}
            </div>
            {!isTerminal && takingAWhile && (
              <p role="status" className="mt-1 text-[13px] text-ink-400">The model is taking a while. You can stop it.</p>
            )}
          </div>
          {isTerminal ? <IconButton icon={X} label="Close" onClick={onDismiss} /> : <Button icon={Square} tone="stop" onClick={onCancel}>Stop</Button>}
        </div>

        {terminalState?.message && (
          <div className="mb-4 rounded-lg bg-danger/10 p-3 text-[13px] text-danger" role="alert">
            {terminalState.message}
          </div>
        )}

        <div>
          {stages.map((s, i) => {
            const done = i < activeIdx;
            const active = i === activeIdx;
            return (
              <div
                key={s.id}
                className={`flex min-h-10 items-center gap-3 rounded-lg px-2 ${
                  active
                    ? 'bg-accent/10 font-medium text-ink-100'
                    : done
                      ? 'text-ink-300'
                      : 'text-ink-400'
                }`}
              >
                <div
                  className={`flex h-5 w-5 items-center justify-center rounded-full border ${
                    done
                      ? 'border-accent-cool/60 bg-accent-cool/20 text-accent-cool'
                      : active
                        ? isTerminal ? 'border-danger/60 bg-danger/20 text-danger' : 'border-accent bg-accent/30 text-accent'
                        : 'border-ink-700 bg-ink-800'
                  }`}
                >
                  {done ? <Check size={12} aria-label="Done" /> : active && isTerminal ? <X size={12} aria-label="Stopped here" /> : active ? <span className="h-2 w-2 rounded-full bg-accent motion-safe:animate-pulse" /> : i + 1}
                </div>
                <div className="shrink-0 text-sm">{s.label}</div>
                {/* What it is doing right now, so a slow step is seen to move. */}
                <div className="min-w-0 flex-1 truncate text-right font-mono text-[13px] font-normal text-ink-400">{active && !isTerminal ? latest : ''}</div>
                {active && retryNotice?.stage === s.id && (
                  <span className="text-[13px] text-warn">
                    Retrying in {Math.round(retryNotice.delayMs / 1000)}s (attempt {retryNotice.attempt})
                  </span>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-ink-400">
          {counters?.files !== undefined && <div>{counters.files} files</div>}
          {counters?.selected !== undefined && <div>{counters.selected} selected</div>}
          {counters?.docs !== undefined && <div>{counters.docs} docs</div>}
          {counters?.externals !== undefined && <div>{counters.externals} outside services</div>}
          {counters?.layers !== undefined && <div>{counters.layers} layers</div>}
          {counters?.done !== undefined && counters?.total !== undefined && (
            <div>{counters.done} of {counters.total} files read</div>
          )}
          {counters?.instructionDone !== undefined && counters?.instructionBatches !== undefined && (
            <div>Guide: {counters.instructionDone} of {counters.instructionBatches} sections</div>
          )}
          {estimatedTokens > 0 && <div>About {estimatedTokens.toLocaleString()} tokens</div>}
        </div>

        <details className="mt-3 border-t border-ink-700 pt-2 text-[13px]">
          <summary className="ui-target flex min-h-9 cursor-pointer items-center text-ink-400 hover:text-ink-100">Log</summary>
          <div className="mt-2 max-h-32 overflow-y-auto font-mono text-[13px]">
            {log.length === 0 ? (
              <div className="text-ink-500">No log entries yet.</div>
            ) : (
              log.slice(-60).map((l, i) => (
                <div
                  key={i}
                  className={
                    l.level === 'error'
                      ? 'text-danger'
                      : l.level === 'warn'
                        ? 'text-warn'
                        : 'text-ink-300'
                  }
                >
                  [{l.stage}] {l.message}
                </div>
              ))
            )}
          </div>
        </details>
      </div>
    </Dialog>
  );
}
