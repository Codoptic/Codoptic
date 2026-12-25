'use client';

import { useEffect, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { Button } from '@/components/ui';

/** Holds every run and schedule at a safe point. While it is on it says so in words, because nothing will move until it is off. */
export function PauseAllSwitch() {
  const [paused, setPaused] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/code-space/pause')
      .then((response) => (response.ok ? (response.json() as Promise<{ paused: boolean }>) : Promise.reject(new Error())))
      .then((state) => setPaused(state.paused))
      .catch(() => setProblem('Could not read whether runs are paused. Refresh the page to try again.'));
  }, []);

  async function change(next: boolean) {
    setBusy(true);
    setProblem(null);
    try {
      const response = await fetch('/api/code-space/pause', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paused: next }) });
      const data = (await response.json().catch(() => null)) as { paused?: boolean; error?: string } | null;
      if (!response.ok || typeof data?.paused !== 'boolean') setProblem(data?.error ?? 'The change was not saved. Try again.');
      else setPaused(data.paused);
    } catch {
      setProblem('Codoptic could not be reached. Check that it is running, then try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex max-w-md flex-col items-start gap-1 text-[13px] sm:items-end sm:text-right">
      <Button icon={paused ? Play : Pause} tone={paused ? 'go' : 'change'} filled={paused === true} busy={busy} disabled={paused === null} onClick={() => void change(!paused)}>
        {paused ? 'Carry on' : 'Pause all'}
      </Button>
      {paused ? <p role="status" className="text-warn">Everything is paused. Commands already running will finish; nothing new starts.</p> : null}
      {problem ? <p role="alert" className="text-danger">{problem}</p> : null}
    </div>
  );
}
