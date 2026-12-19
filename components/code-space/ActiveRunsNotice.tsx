'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { fetchActiveRuns, sendCancelRequest, type ActiveRunSummary } from '@/lib/code-space/client/runRequests';

function minutesSince(startedAt: number, now: number): string {
  const minutes = Math.floor((now - startedAt) / 60_000);
  return minutes < 1 ? '<1 min' : `${minutes} min`;
}

/**
 * Shown when the server refused a run because every run slot is taken. Lists the runs holding the slots
 * and lets the person stop any of them, so they can free a slot without leaving the agent panel.
 */
export function ActiveRunsNotice() {
  const [runs, setRuns] = useState<ActiveRunSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRuns(await fetchActiveRuns());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const stop = async (runId: string) => {
    setStoppingRunId(runId);
    setError(null);
    const outcome = await sendCancelRequest(runId);
    if (!outcome.ok) setError(outcome.error ?? 'The run could not be stopped.');
    await load();
    setStoppingRunId(null);
  };

  const now = Date.now();

  return (
    <div role="region" aria-label="Active runs" className="mt-3 flex flex-col gap-1 font-sans text-[12px] font-medium leading-5 text-[#8e8e93]">
      <span className="text-[11px] uppercase tracking-wider text-[#6e7681]">Runs holding the slots</span>
      {runs === null && !error ? <span>Loading active runs…</span> : null}
      {error ? (
        <span role="alert" className="text-[#c9a46a]">
          {error}
        </span>
      ) : null}
      {runs !== null && runs.length === 0 ? <span>No other runs are active.</span> : null}
      {runs !== null && runs.length > 0 ? (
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
      ) : null}
    </div>
  );
}
