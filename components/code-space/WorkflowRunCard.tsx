'use client';

import { useEffect, useState } from 'react';
import type { WorkflowRunView, WorkflowStepView } from '@/lib/code-space/runtime/workflows/workflowView';

/**
 * One saved workflow's run in the conversation, in plain words: each step with its state, what it made, when it started and
 * the model it ran on when known; what the run is waiting for; a failed step's reason and what can be done; and, once it has
 * finished, what changed, the check that passed, and Undo. Compact by default; "Show details" adds the step names and times.
 * Every action is a button, and the status is announced politely.
 */

const STATUS_WORDS: Record<WorkflowRunView['status'], string> = {
  running: 'Running',
  waiting: 'Waiting for a model limit to reset',
  done: 'Finished',
  failed: 'Stopped at a step that failed',
  stopped: 'Stopped',
  paused_limit: 'Paused by a model limit',
  refused: 'Not started',
  interrupted: 'Interrupted',
};

const STEP_WORDS: Record<WorkflowStepView['state'], string> = {
  pending: 'Waiting to start',
  running: 'Running now',
  done: 'Done',
  failed: 'Failed',
  skipped: 'Not run',
  stopped: 'Stopped',
};

/** The icon and its colour for each state. The words beside it say the same thing, so the icon is never the only cue. */
const STEP_ICON: Record<WorkflowStepView['state'], { mark: string; tone: string }> = {
  pending: { mark: '○', tone: 'text-ink-400' },
  running: { mark: '●', tone: 'text-accent' },
  done: { mark: '✓', tone: 'text-success' },
  failed: { mark: '✕', tone: 'text-danger' },
  skipped: { mark: '–', tone: 'text-ink-500' },
  stopped: { mark: '‖', tone: 'text-ink-300' },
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

/** A step's id in plain words: "change-expiry" reads "Change expiry". The id itself stays in the controls' labels. */
export function plainStepName(id: string): string {
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : id;
}

export function WorkflowRunCard({
  run,
  disabled,
  onStop,
  onSend,
  projectRoot,
  refreshKey,
}: {
  run: WorkflowRunView;
  /** Changes when the conversation gets its next message, so an undo or redo sent from this card is read back as soon as its answer arrives. */
  refreshKey?: number;
  /** The project folder the run belongs to, so Undone is read from its history. Without it the card shows no undo state. */
  projectRoot?: string;
  /** Another run is going in this conversation, so Resume waits for it. */
  disabled: boolean;
  onStop: () => void;
  /** Sends the command to the run; `shownAs` is the short label the conversation shows instead of the command. */
  onSend: (text: string, shownAs?: string) => void;
}) {
  const live = run.status === 'running' || run.status === 'waiting';
  // A failed run is run again from the failed step (its own control), so Resume would be the same action twice.
  const canResume = !live && run.status !== 'done' && run.status !== 'failed' && run.resumeFrom !== undefined;
  const canSave = run.status === 'done' && run.finishedHelpers >= 2;
  // Whether the run is undone is read from the project's history, after a reload too, and again after an undo or redo is sent.
  const [undoState, setUndoState] = useState<'undone' | 'active' | null>(null);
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
  }, [projectRoot, run.status, run.merged.length, run.runId, refreshKey]);
  const undone = undoState === 'undone';
  const canUndo = run.status === 'done' && run.merged.length > 0 && !undone;
  const canRedo = undone && run.status === 'done';
  const [details, setDetails] = useState(false);
  // A Resume or an Approve sent from here waits for the run to move on, so a second press does nothing in the meantime.
  // The press counts as pending only until the run's status or steps change: a later change clears it without a reset.
  const [sent, setSent] = useState<{ key: string; progress: string } | null>(null);
  const progress = `${run.status}|${run.steps.map((step) => step.state).join(',')}`;
  const pending = sent && sent.progress === progress ? sent.key : null;
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setSent(null), 20_000);
    return () => window.clearTimeout(timer);
  }, [pending]);
  const send = (key: string, text: string, shownAs?: string) => {
    if (pending) return;
    setSent({ key, progress });
    onSend(text, shownAs);
  };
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
  // A run that stopped with a command waiting for the person's OK says so, not only that it stopped.
  const waitsForOk = run.status === 'stopped' && run.steps.some((step) => step.waitingCommand);
  const headline = undone ? 'Undone' : waitsForOk ? 'Waiting for your OK' : run.waiting?.kind === 'model_missing' ? 'Waiting for a model to be available' : STATUS_WORDS[run.status];

  return (
    <section aria-label={`Workflow /${run.workflow}`} className="min-w-0 max-w-full rounded-lg border border-ink-700 bg-ink-900 px-3 py-3 text-[13px] leading-5 text-ink-100">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="min-w-0 break-words font-mono text-[14px] font-semibold">/{run.workflow}</h3>
        <p role="status" aria-live="polite" className="text-ink-300">
          {headline} · {done} of {total} steps done · {elapsed}
        </p>
      </header>

      {run.waiting?.kind === 'model_missing' && (
        <div className="mt-2">
          <p className="text-warning">
            {plainWords(run.waiting.detail)}
            {run.waiting.long ? '' : ` It tries again in ${Math.round(run.waiting.ms / 60_000)} min.`}
          </p>
          {/* The run keeps the model it started with. Resume is a new message, so it takes the model chosen in the menu. */}
          <p className="text-ink-300">To switch now, change the model, then press Stop and Resume. Finished steps are kept.</p>
          <button type="button" onClick={openModelMenu} className={`${SMALL} mt-1`}>
            Change model
          </button>
        </div>
      )}
      {run.waiting && run.waiting.kind !== 'model_missing' && (
        <p className="mt-2 text-warning">
          Waiting {duration(run.waiting.ms)} for a model limit to reset. {plainWords(run.waiting.detail)}
        </p>
      )}

      <ol className="mt-3 space-y-1" aria-label="Steps">
        {run.steps.map((step) => (
          <StepRow
            key={step.id}
            step={step}
            current={run.current === step.id}
            waitingForLimit={Boolean(run.waiting) && run.current === step.id}
            showDetails={details}
            canRerun={!live && (step.state === 'done' || step.state === 'failed')}
            disabled={disabled}
            onRerun={() => onSend(`/${run.workflow} run=${run.runId} from=${step.id}`, `Ran ${run.workflow} again from ${step.id}`)}
            approving={pending === `approve:${step.id}`}
            anyPending={pending !== null}
            onApprove={() => send(`approve:${step.id}`, `/${run.workflow} run=${run.runId} approve=${step.id}`, `Approved ${step.id}`)}
          />
        ))}
      </ol>

      {run.failure && (
        <p className="mt-3 text-danger">
          Failed at {run.failure.step}: {plainWords(run.failure.reason.replace(/^Failed: /, ''))}
        </p>
      )}
      {run.failure && <p className="mt-1 text-ink-300">You can run again from {plainStepName(run.failure.step)}, or stop here and change the step.</p>}

      {run.status === 'done' && (run.merged.length > 0 || run.held.length > 0) && (
        <div className="mt-3 space-y-1 text-ink-200">
          {run.merged.length > 0 && <p>Changed: {run.merged.map(plainStepName).join(', ')}.</p>}
          {run.merged.length > 0 && <p className="text-ink-300">The project’s checks passed on these changes.</p>}
          {run.held.map((item) => (
            <p key={`${item.node}-${item.branch}`} className="text-warning">
              Not merged: {plainStepName(item.node)}. {plainWords(item.reason)}
            </p>
          ))}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {live && (
          <button type="button" onClick={onStop} className={BUTTON}>
            Stop
          </button>
        )}
        {canResume && (
          <button type="button" disabled={disabled || pending !== null} aria-busy={pending === 'resume' || undefined} onClick={() => send('resume', `/${run.workflow} run=${run.runId}`, `Resumed ${run.workflow}`)} className={BUTTON}>
            {pending === 'resume' ? 'Resuming…' : 'Resume'}
          </button>
        )}
        {canSave && (
          <button type="button" disabled={disabled} onClick={() => onSend(`/save-workflow ${run.runId}`)} className={BUTTON}>
            Save as workflow
          </button>
        )}
        {canUndo && (
          <button type="button" disabled={disabled} onClick={() => onSend(`/undo-workflow ${run.runId}`, `Undid ${run.workflow}`)} className={BUTTON}>
            Undo
          </button>
        )}
        {canRedo && (
          <button type="button" disabled={disabled} onClick={() => onSend(`/redo-workflow ${run.runId}`, `Put back ${run.workflow}`)} className={BUTTON}>
            Redo
          </button>
        )}
        <button type="button" aria-expanded={details} onClick={() => setDetails((open) => !open)} className={SMALL}>
          {details ? 'Hide details' : 'Show details'}
        </button>
      </div>
    </section>
  );
}

/** Reasons are written with the command in backticks for the log. The card is plain text, so the marks are dropped here. */
export function plainWords(text: string): string {
  return text.replace(/`/g, '');
}

/** The composer's model menu, opened as its own control opens it. */
function openModelMenu(): void {
  document.querySelector<HTMLButtonElement>('[data-model-picker]')?.click();
}

function StepRow({ step, current, waitingForLimit, showDetails, canRerun, disabled, approving, anyPending, onRerun, onApprove }: { step: WorkflowStepView; current: boolean; waitingForLimit: boolean; showDetails: boolean; canRerun: boolean; disabled: boolean; approving: boolean; anyPending: boolean; onRerun: () => void; onApprove: () => void }) {
  // A failed step offers the rerun directly. A finished step keeps it in its own menu, so the list stays quiet; the menu is a
  // button, so it works from the keyboard and by touch.
  const [menuOpen, setMenuOpen] = useState(false);
  const rerunShown = canRerun && (step.state === 'failed' || menuOpen);
  const icon = STEP_ICON[step.state];
  const words = step.retrying ? 'Trying again' : step.state === 'pending' && waitingForLimit ? 'Waiting for a model limit to reset' : STEP_WORDS[step.state];
  return (
    <li aria-current={current ? 'step' : undefined} className={`flex min-w-0 flex-wrap items-center gap-x-2 rounded-md px-2 py-1 ${current ? 'bg-ink-800' : ''}`}>
      <span aria-hidden="true" className={`w-4 shrink-0 text-center ${icon.tone}`}>
        {icon.mark}
      </span>
      <span className="min-w-0 break-words text-[13px] font-medium">{plainStepName(step.id)}</span>
      <span className="text-ink-300">{words}</span>
      {step.items && step.items.total > 0 && <span className="text-ink-400">{step.items.done} of {step.items.total} items</span>}
      {step.startedAt !== undefined && <span className="text-ink-500">{clock(step.startedAt)}</span>}
      {step.made && <span className="basis-full pl-6 text-ink-200">{step.made}</span>}
      {step.retrying && <span className="basis-full pl-6 text-warning">{step.retrying}</span>}
      {step.checkOutput && step.checkOutput.length > 0 && (
        <span className="basis-full min-w-0 pl-6 font-mono text-[12px] leading-5 text-ink-300">
          {step.checkOutput.map((line, index) => (
            <span key={index} className="block break-words">{line}</span>
          ))}
        </span>
      )}
      {step.reason && <span className="basis-full pl-6 text-danger">{plainWords(step.reason)}</span>}
      {step.waitingCommand && (
        <span className="flex basis-full flex-wrap items-center gap-2 pl-6">
          <span className="text-warning">Waiting for your OK to run {step.waitingCommand}.</span>
          <button type="button" disabled={disabled || anyPending} aria-busy={approving || undefined} onClick={onApprove} aria-label={`Approve ${step.id}`} className={BUTTON}>
            {approving ? 'Approving…' : 'Approve'}
          </button>
        </span>
      )}
      {showDetails && (
        <span className="basis-full pl-6 font-mono text-[11.5px] text-ink-500">
          {step.id}
          {step.model ? ` · model ${step.model}` : ''}
        </span>
      )}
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
