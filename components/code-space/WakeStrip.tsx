'use client';

import { BellOff, Moon, Sunrise } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { IconButton } from '@/components/ui';
import { describeNetworkError } from '@/lib/code-space/client/networkError';
import { whenIt } from '@/lib/code-space/wakeTime';
import type { WakeView } from '@/lib/code-space/runtime/wakes/store';
import { LoopJournal } from './LoopJournal';

const LOOK_MS = 15_000;

/** Wakes a sleeping conversation now, or calls its wait off. The reply says what happened. */
export async function actOnWake(sessionId: string, action: 'wake' | 'cancel'): Promise<{ ok: boolean; said: string }> {
  try {
    const answer = await fetch('/api/code-space/wakes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, do: action }) });
    const body = (await answer.json().catch(() => ({}))) as { said?: string; error?: string };
    return { ok: answer.ok, said: body.said ?? body.error ?? 'That did not work. Try again.' };
  } catch (error) {
    return { ok: false, said: describeNetworkError(error) };
  }
}

/** Shown above the message box while this conversation sleeps: why, until when, and the two things to do about it. */
export function WakeStrip({ sessionId, running, liveKey }: { sessionId?: string; running: boolean; liveKey?: string }) {
  const [wake, setWake] = useState<WakeView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const look = useCallback(async () => {
    if (!sessionId) return setWake(null);
    const answer = await fetch(`/api/code-space/wakes?session=${encodeURIComponent(sessionId)}`).catch(() => null);
    if (answer?.ok) setWake(((await answer.json()) as { wakes: WakeView[] }).wakes?.[0] ?? null);
  }, [sessionId]);
  useEffect(() => {
    setWake(null);
    setError(null);
    void look();
  }, [look, running]);
  // Looked at again only while something waits: an idle conversation asks nothing of the server.
  useEffect(() => {
    if (!wake) return;
    const timer = setInterval(() => document.visibilityState === 'visible' && void look(), LOOK_MS);
    return () => clearInterval(timer);
  }, [wake, look]);
  if (!wake) return null;
  const act = async (action: 'wake' | 'cancel') => {
    setBusy(true);
    const result = await actOnWake(wake.sessionId, action);
    setBusy(false);
    setError(result.ok ? null : result.said);
    await look();
  };
  return (
    <div role="status" className="flex flex-shrink-0 items-center gap-2 border-t border-ink-700 bg-ink-900 px-3 py-1.5 text-[13px] leading-5">
      <Moon size={16} aria-hidden className="shrink-0 text-ink-400" />
      <span className="min-w-0 flex-1">
        <span className="font-medium text-ink-200">{running ? 'Wakes' : 'Asleep, wakes'} {whenIt(wake)}</span>
        <span className="block truncate text-ink-400" title={wake.reason}>{wake.reason}</span>
        <LoopJournal sessionId={wake.sessionId} liveKey={liveKey} />
        {error && <span role="alert" className="block text-danger">{error}</span>}
      </span>
      {!running && <IconButton icon={Sunrise} label="Wake now" tone="go" disabled={busy} onClick={() => void act('wake')} />}
      <IconButton icon={BellOff} label="Don’t wake it" tip="Call the wait off" tone="stop" disabled={busy} onClick={() => void act('cancel')} />
    </div>
  );
}
