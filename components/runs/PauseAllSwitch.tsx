'use client';

import { useEffect, useState } from 'react';

/** Pause all Code runs: one switch that holds every schedule and run at a safe point, and carries on where each was when turned off. */
export function PauseAllSwitch() {
  const [paused, setPaused] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/code-space/pause')
      .then((response) => response.json() as Promise<{ paused: boolean }>)
      .then((state) => setPaused(state.paused))
      .catch(() => setProblem('Could not read whether runs are paused. Refresh the page to try again.'));
  }, []);

  async function change(next: boolean) {
    setBusy(true);
    setProblem(null);
    try {
      const response = await fetch('/api/code-space/pause', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paused: next }),
      });
      const data = (await response.json().catch(() => null)) as { paused?: boolean; error?: string } | null;
      if (!response.ok || typeof data?.paused !== 'boolean') setProblem(data?.error ?? 'The change did not save. Try again.');
      else setPaused(data.paused);
    } catch {
      setProblem('The change did not reach Codoptic. Check that it is running, then try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-1 text-[13px]">
      <label className="flex items-center gap-2 font-medium">
        <input
          type="checkbox"
          role="switch"
          checked={paused === true}
          disabled={paused === null || busy}
          onChange={(event) => void change(event.currentTarget.checked)}
        />
        Pause all Code runs
      </label>
      <p className="text-[var(--rl-muted)]">
        {paused === null
          ? 'Checking…'
          : paused
            ? 'On. No schedule starts, no run resumes by itself, and new model turns wait. Commands already running finish. Turn this off to carry on where each run was.'
            : 'Off. Runs and schedules carry on as usual.'}
      </p>
      {problem ? <p role="alert" className="text-[var(--rl-muted)]">{problem}</p> : null}
    </div>
  );
}
