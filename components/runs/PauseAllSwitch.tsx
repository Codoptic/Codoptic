'use client';

import { useCallback, useEffect, useState } from 'react';
import { Pause, Play, RotateCw } from 'lucide-react';
import { Button, IconButton } from '@/components/ui';

/** Holds every run and schedule at a safe point. While it is on it says so in words, because nothing will move until it is off. */
export function PauseAllSwitch() {
  const [paused, setPaused] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Read again when the page comes back into view: the pause may have been changed from another window or device.
  const read = useCallback(() => {
    fetch('/api/code-space/pause')
      .then((response) => (response.ok ? (response.json() as Promise<{ paused: boolean }>) : Promise.reject(new Error())))
      .then((state) => {
        setPaused(state.paused);
        setProblem(null);
      })
      .catch(() => setProblem('Could not read whether runs are paused.'));
  }, []);
  useEffect(() => {
    read();
    const again = () => {
      if (document.visibilityState === 'visible') read();
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [read]);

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
      <Button title="Pause runs and schedules" icon={paused ? Play : Pause} tone={paused ? 'go' : 'change'} filled={paused === true} busy={busy} disabled={paused === null} onClick={() => void change(!paused)}>
        {paused ? 'Carry on' : 'Pause all'}
      </Button>
      {paused ? <p role="status" className="text-warn">Everything is paused. Commands already running will finish; nothing new starts.</p> : null}
      {problem ? (
        <p role="alert" className="flex flex-wrap items-center gap-x-3 text-danger">
          <span>{problem}</span>
          <IconButton icon={RotateCw} tone="warn" label="Try again" tip="Try again" onClick={read} />
        </p>
      ) : null}
    </div>
  );
}
