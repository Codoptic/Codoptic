'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { TicAction } from '@/lib/tic/api';
import type { TicView } from '@/lib/tic/service';

export type TicReply = { ok: true; tic?: string } | { ok: false; error: string };

/** Busy Tic is looked at every two seconds, idle Tic every fifteen. A press counts as busy for a little while, before the server says so. */
export const FAST_MS = 2_000;
export const SLOW_MS = 15_000;
const JUST_SENT_MS = 10_000;

export interface TicLive {
  view: TicView | null;
  error: string | null;
  setError: (message: string | null) => void;
  refresh: () => Promise<TicView | null>;
  act: (action: TicAction) => Promise<TicReply>;
}

/** Reads a Tic and sends its actions. `endpoint` is the Mac or phone route; the Tic id goes in as `?tic=`. */
export function useTic(endpoint: string, picked: string | null, onUnauthorised?: () => void): TicLive {
  const [view, setView] = useState<TicView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const viewRef = useRef<TicView | null>(null);
  const sentAt = useRef(0);
  const seq = useRef(0);
  const unauthorised = useRef(onUnauthorised);
  unauthorised.current = onUnauthorised;

  const urlFor = useCallback((id: string | null | undefined) => (id ? `${endpoint}?tic=${encodeURIComponent(id)}` : endpoint), [endpoint]);

  const refresh = useCallback(async (): Promise<TicView | null> => {
    const mine = ++seq.current;
    try {
      const response = await fetch(urlFor(pickedRef.current ?? viewRef.current?.tic.id), { cache: 'no-store' });
      if (response.status === 401) { unauthorised.current?.(); setError('Unlock Codoptic to go on.'); return null; }
      const body = (await response.json().catch(() => null)) as TicView | null;
      if (!response.ok || !body || !body.tic) { setError('Tic did not answer. Trying again.'); return null; }
      // A newer read has started: this answer is out of date.
      if (mine !== seq.current) return null;
      viewRef.current = body;
      setView(body);
      setError(null);
      return body;
    } catch {
      setError("Can't reach Tic just now. Trying again.");
      return null;
    }
  }, [urlFor]);

  const act = useCallback(async (action: TicAction): Promise<TicReply> => {
    sentAt.current = Date.now();
    let reply: TicReply;
    try {
      const response = await fetch(urlFor(action.tic), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action) });
      if (response.status === 401) { unauthorised.current?.(); return { ok: false, error: 'Unlock Codoptic to go on.' }; }
      const body = (await response.json().catch(() => null)) as TicReply | null;
      reply = body && typeof body.ok === 'boolean' ? body : { ok: false, error: 'Tic did not answer. Nothing was changed.' };
    } catch {
      reply = { ok: false, error: "Can't reach Tic. Nothing was sent." };
    }
    await refresh();
    return reply;
  }, [refresh, urlFor]);

  // Polls while busy or just pressed, slowly otherwise; looks again as soon as the page is seen.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const schedule = () => {
      if (stopped) return;
      const current = viewRef.current;
      const fast = Boolean(current?.busy) || Date.now() - sentAt.current < JUST_SENT_MS;
      timer = setTimeout(tick, fast ? FAST_MS : SLOW_MS);
    };
    const tick = async () => {
      await refresh();
      schedule();
    };
    const seen = () => {
      if (document.visibilityState !== 'visible') return;
      clearTimeout(timer);
      void tick();
    };
    void tick();
    document.addEventListener('visibilitychange', seen);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [refresh, picked]);

  return { view, error, setError, refresh, act };
}
