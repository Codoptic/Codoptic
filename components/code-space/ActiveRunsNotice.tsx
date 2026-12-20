'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { describeNetworkError } from '@/lib/code-space/client/networkError';
import { fetchActiveRuns, sendCancelRequest, type ActiveRunSummary } from '@/lib/code-space/client/runRequests';

/** How the list is shown: 'limit' only when the server refused a run for lack of slots; 'always' as a compact panel summary. */
export type ActiveRunsVariant = 'limit' | 'always';

const POLL_INTERVAL_MS = 10_000;

function minutesSince(startedAt: number, now: number): string {
  const minutes = Math.floor((now - startedAt) / 60_000);
  return minutes < 1 ? '<1 min' : `${minutes} min`;
}

/**
 * Lists the runs holding the server's run slots and lets the person stop any of them.
 * 'limit' (default) is shown when the server refused a run because every slot was taken.
 * 'always' is a collapsible "Active runs (N)" summary, hidden when N is 0, polled every 10 s while the tab is visible.
 */
export function ActiveRunsNotice({ variant = 'limit' }: { variant?: ActiveRunsVariant }) {
  const [runs, setRuns] = useState<ActiveRunSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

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

  const runList =
    runs !== null && count > 0 ? (
      <ul className="flex flex-col gap-1">
        {runs.map((run) => (
          <li key={run.runId} className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-[#d6d6d6]">{run.projectName}</span>
            <span className="shrink-0">{minutesSince(run.startedAt, now)}</span>
            {run.attachedClients === 0 ? <span className="shrink-0 text-[#c9a46a]">no client attached</span> : null}
            <button
              type="button"
              aria-label={`Stop run in ${run.projectName}`}
              disabled={stoppingRunId !== null}
              onClick={() => void stop(run.runId)}
              className="ml-auto shrink-0 rounded-md border border-[#5b1d1d] px-2 py-0.5 text-[12px] font-medium text-[#ffa198] hover:bg-[#2a1214] disabled:opacity-40"
            >
              Stop
            </button>
          </li>
        ))}
      </ul>
    ) : null;

  const errorLine = error ? (
    <span role="alert" className="text-[#c9a46a]">
      {error}
    </span>
  ) : null;

  if (variant === 'always') {
    if (count === 0 && !error) return null;
    return (
      <div role="region" aria-label="Active runs" className="flex flex-col gap-1 border-t border-[#242424] bg-[#0d1117] px-3 py-1.5 font-sans text-[12px] font-medium leading-5 text-[#8e8e93]">
        {count > 0 ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((open) => !open)}
            className="flex items-center gap-1 self-start text-left text-[#d6d6d6] hover:text-[#ffffff]"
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
    <div role="region" aria-label="Active runs" className="mt-3 flex flex-col gap-1 font-sans text-[12px] font-medium leading-5 text-[#8e8e93]">
      <span className="text-[11px] uppercase tracking-wider text-[#6e7681]">Runs holding the slots</span>
      {runs === null && !error ? <span>Loading active runs…</span> : null}
      {errorLine}
      {runs !== null && count === 0 ? <span>No other runs are active.</span> : null}
      {runList}
    </div>
  );
}
