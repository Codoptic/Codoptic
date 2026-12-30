'use client';

import { useEffect, useState } from 'react';
import type { WorkflowRunView, WorkflowStepView } from '@/lib/code-space/runtime/workflows/workflowView';

/**
 * One saved workflow's run in the conversation: its steps in order with their state, the one running now, the time, a failed
 * step's reason in one sentence, and the actions. Stop ends the run; Resume and Run again from here send `/name` again with
 * the run id, so they go through the same path as a typed message.
 */

const STATUS_WORDS: Record<WorkflowRunView['status'], string> = {
  running: 'Running',
  waiting: 'Waiting for a model limit',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  paused_limit: 'Paused by a model limit',
  refused: 'Not started',
  interrupted: 'Interrupted',
};

const STEP_WORDS: Record<WorkflowStepView['state'], string> = {
  pending: 'Waiting',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  skipped: 'Not run',
  stopped: 'Stopped',
};

const BUTTON = 'ui-row inline-flex min-h-11 items-center rounded-lg border border-ink-600 px-3 text-[13px] font-medium text-ink-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
const SMALL = 'inline-flex min-h-9 items-center rounded-md px-2 text-[12px] text-ink-300 underline-offset-2 hover:text-ink-100 hover:underline disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

function clock(at: number | undefined): string {
  if (at === undefined) return '';
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function WorkflowRunCard({
  run,
  disabled,
  onStop,
  onSend,
  projectRoot,
}: {
  run: WorkflowRunView;
  /** The project folder the run belongs to, so Undone is read from its history. Without it the card shows no undo state. */
  projectRoot?: string;
  /** Another run is going in this conversation, so Resume waits for it. */
  disabled: boolean;
  onStop: () => void;
  /** Sends the command to the run; `shownAs` is the short label the conversation shows instead of the command. */
  onSend: (text: string, shownAs?: string) => void;
}) {
  const live = run.status === 'running' || run.status === 'waiting';
  const canResume = !live && run.status !== 'done' && run.resumeFrom !== undefined;
  const canSave = run.status === 'done' && run.finishedHelpers >= 2;
  // Whether the run is undone is read from the project's history, after a reload too, and again after an undo or redo is sent.
  const [undoState, setUndoState] = useState<'undone' | 'active' | null>(null);
  const [checkTick, setCheckTick] = useState(0);
  useEffect(() => {
    if (!projectRoot || run.status !== 'done' || run.merged.length === 0) return;
    let cancelled = false;
    fetch(`/api/code-space/workflow-runs/undo-state?projectRoot=${encodeURIComponent(projectRoot)}&runId=${encodeURIComponent(run.runId)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { ok?: boolean; state?: 'undone' | 'active' } | null) => {
        if (!cancelled && body?.ok && body.state) setUndoState(body.state);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectRoot, run.status, run.merged.length, run.runId, checkTick]);
  const undone = undoState === 'undone';
  const canRedo = undone && run.status === 'done';
  // Undo takes back what the run merged; it is offered once a finished run has merged something into the project.
  const canUndo = run.status === 'done' && run.merged.length > 0 && !undone;
  // The clock ticks while the run is live; a finished run shows its own end.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  const elapsed = duration((run.endedAt ?? now ?? run.startedAt) - run.startedAt);
  const total = run.steps.length;
  const done = run.steps.filter((step) => step.state === 'done').length;

  return (
    <section aria-label={`Workflow /${run.workflow}`} className="min-w-0 max-w-full rounded-lg border border-ink-700 bg-ink-900 px-3 py-3 text-[13px] leading-5 text-ink-100">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="min-w-0 break-words font-mono text-[14px] font-semibold">/{run.workflow}</h3>
        <p role="status" className="text-ink-300">
          {undone ? 'Undone' : STATUS_WORDS[run.status]} · {done} of {total} steps · {elapsed}
        </p>
      </header>

      {run.waiting && (
        <p className="mt-2 text-warning">
          Waiting {duration(run.waiting.ms)} for a model limit to reset. {run.waiting.detail}
        </p>
      )}

      <ol className="mt-3 space-y-1" aria-label="Steps">
        {run.steps.map((step) => (
          <StepRow key={step.id} step={step} current={run.current === step.id} canRerun={!live && (step.state === 'done' || step.state === 'failed')} disabled={disabled} onRerun={() => onSend(`/${run.workflow} run=${run.runId} from=${step.id}`, `Ran ${run.workflow} again from ${step.id}`)} />
        ))}
      </ol>

      {run.failure && (
        <p className="mt-3 text-danger">
          Failed at {run.failure.step}: {run.failure.reason}
        </p>
      )}

      {run.status === 'done' && (run.merged.length > 0 || run.held.length > 0) && (
        <div className="mt-3 space-y-1 text-ink-200">
          {run.merged.length > 0 && <p>Merged: {run.merged.join(', ')}.</p>}
          {run.held.map((item) => (
            <p key={`${item.node}-${item.branch}`} className="text-warning">
              Held, not merged: {item.node} ({item.branch}): {item.reason}
            </p>
          ))}
        </div>
      )}

      {(live || canResume || canSave || canUndo || canRedo) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {live && (
            <button type="button" onClick={onStop} className={BUTTON}>
              Stop
            </button>
          )}
          {canResume && (
            <button type="button" disabled={disabled} onClick={() => onSend(`/${run.workflow} run=${run.runId}`, `Resumed ${run.workflow}`)} className={BUTTON}>
              Resume
            </button>
          )}
          {canSave && (
            <button type="button" disabled={disabled} onClick={() => onSend(`/save-workflow ${run.runId}`)} className={BUTTON}>
              Save as workflow
            </button>
          )}
          {canUndo && (
            <button type="button" disabled={disabled} onClick={() => { onSend(`/undo-workflow ${run.runId}`, `Undid ${run.workflow}`); window.setTimeout(() => setCheckTick((tick) => tick + 1), 1500); }} className={BUTTON}>
              Undo
            </button>
          )}
          {canRedo && (
            <button type="button" disabled={disabled} onClick={() => { onSend(`/redo-workflow ${run.runId}`, `Put back ${run.workflow}`); window.setTimeout(() => setCheckTick((tick) => tick + 1), 1500); }} className={BUTTON}>
              Redo
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function StepRow({ step, current, canRerun, disabled, onRerun }: { step: WorkflowStepView; current: boolean; canRerun: boolean; disabled: boolean; onRerun: () => void }) {
  // A failed step offers the rerun directly. A finished step keeps it in its own menu, so the list stays quiet; the menu is a
  // button, so it works from the keyboard and by touch.
  const [menuOpen, setMenuOpen] = useState(false);
  const rerunShown = canRerun && (step.state === 'failed' || menuOpen);
  const mark = step.state === 'done' ? '✓' : step.state === 'failed' ? '✕' : step.state === 'running' ? '●' : step.state === 'stopped' ? '‖' : '○';
  const tone = step.state === 'failed' ? 'text-danger' : step.state === 'done' ? 'text-success' : step.state === 'running' ? 'text-accent' : 'text-ink-400';
  return (
    <li aria-current={current ? 'step' : undefined} className={`flex min-w-0 flex-wrap items-center gap-x-2 rounded-md px-2 py-1 ${current ? 'bg-ink-800' : ''}`}>
      <span aria-hidden="true" className={`w-4 shrink-0 text-center ${tone}`}>
        {mark}
      </span>
      <span className="min-w-0 break-all font-mono text-[12.5px]">{step.id}</span>
      <span className="text-ink-400">{STEP_WORDS[step.state]}</span>
      {step.items && step.items.total > 0 && <span className="text-ink-400">{step.items.done} of {step.items.total} items</span>}
      {step.startedAt !== undefined && <span className="text-ink-500">{clock(step.startedAt)}</span>}
      {step.reason && <span className="basis-full pl-6 text-danger">{step.reason}</span>}
      {canRerun && step.state !== 'failed' && (
        <button type="button" aria-expanded={menuOpen} aria-label={`Actions for ${step.id}`} onClick={() => setMenuOpen((open) => !open)} className="ml-auto inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-2 text-[16px] text-ink-300 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          ⋯
        </button>
      )}
      {rerunShown && (
        <button type="button" disabled={disabled} onClick={onRerun} className={`${SMALL} ${step.state === 'failed' ? 'ml-auto' : 'basis-full pl-6'}`} aria-label={`Run again from ${step.id}`}>
          Run again from here
        </button>
      )}
    </li>
  );
}
