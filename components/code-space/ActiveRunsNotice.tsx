'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { describeNetworkError } from '@/lib/code-space/client/networkError';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { needsStopAsk } from '@/components/shared/stopRule';
import { fetchActiveRuns, sendCancelRequest, type ActiveRunSummary } from '@/lib/code-space/client/runRequests';

/** How the list is shown: 'limit' only when the server refused a run for lack of slots; 'always' as a compact panel summary. */
export type ActiveRunsVariant = 'limit' | 'always';

const POLL_INTERVAL_MS = 10_000;
const OWN_RUN_SETTLE_MS = 2_000;

function minutesSince(startedAt: number, now: number): string {
  const minutes = Math.floor((now - startedAt) / 60_000);
  return minutes < 1 ? '<1 min' : `${minutes} min`;
}

/**
 * Lists the runs holding the server's run slots and lets the person stop any of them.
 * 'limit' (default) is shown when the server refused a run because every slot was taken.
 * 'always' is a collapsible "Active runs (N)" summary, hidden when N is 0, polled every 10 s while the tab is visible.
 * With `ownRunShown` this panel already shows its own run and its Stop button, so the summary waits for a second run.
 */
export function ActiveRunsNotice({ variant = 'limit', ownRunShown = false }: { variant?: ActiveRunsVariant; ownRunShown?: boolean }) {
  const [runs, setRuns] = useState<ActiveRunSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  // True while the list may still hold this panel's own run. The list is only read every 10 s, so a run that had just ended was counted as
  // "Active runs (1)" with nothing running. The server lets go of a run a moment after its last event, so the list is read again after that.
  const [ownListed, setOwnListed] = useState(ownRunShown);
  if (ownRunShown && !ownListed) setOwnListed(true);

  const load = useCallback(async () => {
    try {
      setRuns(await fetchActiveRuns());
      setError(null);
    } catch (err) {
      setError(describeNetworkError(err));
    }
  }, []);

  useEffect(() => {
    if (variant === 'limit') void load();
  }, [variant, load]);

  useEffect(() => {
    if (variant !== 'always') return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stopPolling = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void load();
        stopPolling();
        timer = setInterval(() => void load(), POLL_INTERVAL_MS);
      } else {
        stopPolling();
      }
    };
    onVisibilityChange();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stopPolling();
    };
  }, [variant, load]);

  useEffect(() => {
    if (variant !== 'always' || ownRunShown || !ownListed) return;
    const timer = setTimeout(() => void load().then(() => setOwnListed(false)), OWN_RUN_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [variant, ownRunShown, ownListed, load]);

  const stop = async (runId: string) => {
    setStoppingRunId(runId);
    setError(null);
    const outcome = await sendCancelRequest(runId);
    // Reload first: a successful reload clears the error, so a failed Stop's message is set after it.
    await load();
    if (!outcome.ok) setError(outcome.error ?? 'The run could not be stopped.');
    setStoppingRunId(null);
  };

  const now = Date.now();
  const count = runs?.length ?? 0;
  // A run that has worked for a while asks first, as it does on the Runs page and in the conversation.
  const [askFor, setAskFor] = useState<ActiveRunSummary | null>(null);
  const askName = askFor ? (askFor.name ?? askFor.projectName) : '';

  const runList =
    runs !== null && count > 0 ? (
      <>
        <ul className="flex flex-col gap-1">
          {runs.map((run) => (
            <li key={run.runId} className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate text-ink-200">{run.name ?? run.projectName}</span>
              <span className="shrink-0">{minutesSince(run.startedAt, now)}</span>
              {run.attachedClients === 0 ? <span className="shrink-0 text-warn">no client attached</span> : null}
              <button
                type="button"
                aria-label={`Stop run in ${run.name ?? run.projectName}`}
                disabled={stoppingRunId !== null}
                onClick={() => (needsStopAsk(run.startedAt, now) ? setAskFor(run) : void stop(run.runId))}
                className="ml-auto shrink-0 rounded-md border border-danger px-2 py-0.5 text-[13px] font-medium text-danger hover:bg-ink-850 disabled:opacity-40"
              >
                Stop
              </button>
            </li>
          ))}
        </ul>
        <ConfirmDialog
          open={askFor !== null}
          title="Stop this run?"
          message={`${askName} has worked for ${minutesSince(askFor?.startedAt ?? now, now)}. Edits already made stay. You can send a message later to carry on.`}
          confirmLabel="Stop the run"
          onCancel={() => setAskFor(null)}
          onConfirm={() => {
            const id = askFor!.runId;
            setAskFor(null);
            void stop(id);
          }}
        />
      </>
    ) : null;

  const errorLine = error ? (
    <span role="alert" className="text-warn">
      {error}
    </span>
  ) : null;

  if (variant === 'always') {
    if (count <= (ownListed ? 1 : 0) && !error) return null;
    return (
      <div role="region" aria-label="Active runs" className="flex flex-col gap-1 border-t border-ink-700 bg-ink-900 px-3 py-1.5 font-sans text-[13px] font-medium leading-5 text-ink-400">
        {count > 0 ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((open) => !open)}
            className="ui-row flex items-center gap-1 self-start text-left text-ink-200 hover:text-ink-100"
          >
            Active runs ({count})
          </button>
        ) : null}
        {errorLine}
        {expanded ? runList : null}
      </div>
    );
  }

  return (
    <div role="region" aria-label="Active runs" className="mt-3 flex flex-col gap-1 font-sans text-[13px] font-medium leading-5 text-ink-400">
      <span className="text-[13px] text-ink-400">Runs holding the slots</span>
      {runs === null && !error ? <span>Loading active runs…</span> : null}
      {errorLine}
      {runs !== null && count === 0 ? <span>No other runs are active.</span> : null}
      {runList}
    </div>
  );
}
