'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TicAction, TicReply as ServerTicReply } from '@/lib/tic/api';
import { confirmId } from '@/lib/tic/confirmId';
import { applyDelta, mergeSnapshot } from './liveState';
import type { ChatAction, ChoiceEntry, LiveTurn, StreamEvent, TicLiveView } from './liveTypes';
import { followStream, pause, retryDelayMs } from './stream';

/** The server's reply to a Tic action, as the screen reads it. */
export type TicReply = ServerTicReply;

/** Busy Tic is looked at every two seconds, idle Tic every fifteen. A press counts as busy for a little while, before the server says so. */
export const FAST_MS = 2_000;
export const SLOW_MS = 15_000;
const JUST_SENT_MS = 10_000;

export interface TicLive {
  view: TicLiveView | null;
  /** The reply being written, or null. */
  live: LiveTurn | null;
  error: string | null;
  setError: (message: string | null) => void;
  refresh: () => Promise<TicLiveView | null>;
  act: (action: ChatAction) => Promise<TicReply>;
  /** True while a message is being sent: the stream is open even before Tic reports busy. */
  saving: boolean;
  /** The conversation is not this Tic's (removed, or another Tic's): the screen forgets it. */
  loadConversation: (id: string) => Promise<ChoiceEntry[] | 'gone' | null>;
  /** The Tic asked for is no longer here: the screen falls back to the first one. */
  missing: string | null;
}

const CANT_REACH = "Can't reach Codoptic on your Mac. Trying again.";
const CHECK_MAC = 'Check that Codoptic is open and the Mac is awake.';
const UNREACHABLE_HINT_MS = 30_000;

/** Reads a Tic, streams its reply while it is busy, and sends its actions. `endpoint` is the Mac or phone route; the Tic id goes in as `?tic=`. */
export function useTic(endpoint: string, picked: string | null, onUnauthorised?: () => void, confirm?: (request: string) => Promise<string | null>): TicLive {
  const [view, setView] = useState<TicLiveView | null>(null);
  const [live, setLive] = useState<LiveTurn | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [sending, setSending] = useState(0);
  const [kick, setKick] = useState(0);
  const pickedRef = useRef(picked);
  const viewRef = useRef<TicLiveView | null>(null);
  const liveRef = useRef<LiveTurn | null>(null);
  const sentAt = useRef(0);
  const seq = useRef(0);
  const unauthorised = useRef(onUnauthorised);
  const asks = useRef(confirm);
  // A layout effect, so the reads and presses that start in the effects below see the latest values.
  useLayoutEffect(() => {
    pickedRef.current = picked;
    unauthorised.current = onUnauthorised;
    asks.current = confirm;
  });

  const unreachableSince = useRef<number | null>(null);
  const unreachableTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(unreachableTimer.current ?? undefined), []);

  const urlFor = useCallback((id: string | null | undefined) => (id ? `${endpoint}?tic=${encodeURIComponent(id)}` : endpoint), [endpoint]);

  const commit = useCallback((next: TicLiveView) => {
    viewRef.current = next;
    setView(next);
    const merged = mergeSnapshot(liveRef.current, next.live);
    liveRef.current = merged;
    setLive(merged);
  }, []);

  const refresh = useCallback(async (): Promise<TicLiveView | null> => {
    const mine = ++seq.current;
    try {
      const response = await fetch(urlFor(pickedRef.current ?? viewRef.current?.tic.id), { cache: 'no-store' });
      if (response.status === 401) { unauthorised.current?.(); setError('Unlock Codoptic to go on.'); return null; }
      const body = (await response.json().catch(() => null)) as TicLiveView | null;
      // The phone gateway refuses a page that did not come from the phone link (403 wrong_origin): say where the link is, not that Tic is silent.
      if (response.status === 403 && (body as unknown as { error?: { code?: unknown } } | null)?.error?.code === 'wrong_origin') {
        setError("This page opens from your phone's own link. On your Mac, open Codoptic, then Settings, then Phone, and scan the code.");
        return null;
      }
      // The phone gateway refuses any browser that is not the paired phone (403 phone_only): say where Tic lives, not that it is silent.
      if (response.status === 403 && (body as unknown as { error?: { code?: unknown } } | null)?.error?.code === 'phone_only') {
        setError('Open this page on your paired phone.');
        return null;
      }
      if (!response.ok || !body || !body.tic) { setError('Tic did not answer. Trying again.'); return null; }
      // A newer read has started: this answer is out of date.
      if (mine !== seq.current) return null;
      // The server shows the first Tic when the one asked for is gone. That is not shown as if it were the one asked for.
      const asked = pickedRef.current;
      if (asked && body.tic.id !== asked) { setMissing(asked); return null; }
      commit(body);
      setError(null);
      setMissing(null);
      unreachableSince.current = null;
      clearTimeout(unreachableTimer.current ?? undefined);
      return body;
    } catch {
      // No answer at all: a dropped signal is common, so the first word is only that it cannot be reached. After about 30 seconds
      // of no answer, the step to take is added.
      if (unreachableSince.current === null) {
        unreachableSince.current = Date.now();
        clearTimeout(unreachableTimer.current ?? undefined);
        unreachableTimer.current = setTimeout(() => setError(`${CANT_REACH} ${CHECK_MAC}`), UNREACHABLE_HINT_MS);
      }
      // A later failed retry keeps the step once it has been shown; it never drops back to the short words.
      setError(Date.now() - unreachableSince.current >= UNREACHABLE_HINT_MS ? `${CANT_REACH} ${CHECK_MAC}` : CANT_REACH);
      return null;
    }
  }, [commit, urlFor]);

  const apply = useCallback((event: StreamEvent) => {
    if (event.type === 'view') {
      commit(event.view);
      return;
    }
    if (event.type === 'delta') {
      const next = applyDelta(liveRef.current, event, Date.now());
      liveRef.current = next.live;
      setLive(next.live);
      if (next.resync) void refresh();
      return;
    }
    liveRef.current = event.live;
    setLive(event.live);
  }, [commit, refresh]);

  const act = useCallback(async (action: ChatAction): Promise<TicReply> => {
    sentAt.current = Date.now();
    const says = action.do === 'say';
    if (says) setSending((count) => count + 1);
    let reply: TicReply;
    try {
      const send = (body: unknown) => fetch(urlFor(action.tic), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      let response = await send(action);
      if (response.status === 401) { unauthorised.current?.(); if (says) setSending((count) => count - 1); return { ok: false, error: 'Unlock Codoptic to go on.' }; }
      let body = (await response.json().catch(() => null)) as (TicReply & { code?: string }) | null;
      // Spending, deleting and opening new access need the passkey on the phone: ask, then send the same action again.
      if (body?.code === 'confirm' && asks.current && action.do !== 'unqueue') {
        const toolCallId = await confirmId(action as TicAction);
        const refused = await asks.current(toolCallId);
        if (refused) { if (says) setSending((count) => count - 1); return { ok: false, error: refused }; }
        response = await send({ ...action, toolCallId });
        body = (await response.json().catch(() => null)) as TicReply | null;
      }
      reply = body && typeof body.ok === 'boolean' ? body : { ok: false, error: 'Tic did not answer. Nothing was changed.' };
    } catch {
      reply = { ok: false, error: "Can't reach Tic. Nothing was sent." };
    }
    // The view is read first, so the live feed is not dropped and opened again between the two.
    await refresh();
    if (says) setSending((count) => count - 1);
    return reply;
  }, [refresh, urlFor]);

  const loadConversation = useCallback(async (id: string): Promise<ChoiceEntry[] | 'gone' | null> => {
    const ticId = viewRef.current?.tic.id;
    if (!ticId) return null;
    try {
      const response = await fetch(`${urlFor(ticId)}&conversation=${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (response.status === 401) { unauthorised.current?.(); return null; }
      if (response.status === 404) return 'gone';
      const body = (await response.json().catch(() => null)) as { entries?: ChoiceEntry[] } | null;
      if (!response.ok || !body || !Array.isArray(body.entries)) return null;
      return body.entries;
    } catch {
      // History says what failed and offers Try again, so the page-wide error line stays clear.
      return null;
    }
  }, [urlFor]);

  // The stream is open while Tic is busy or a message is on its way. It is retried with backoff; polling carries on regardless.
  const streaming = Boolean(view?.busy) || sending > 0;
  const ticId = view?.tic.id ?? null;
  useEffect(() => {
    if (!streaming || !ticId) return;
    const controller = new AbortController();
    const url = `${urlFor(ticId)}&stream=1`;
    void (async () => {
      let attempt = 0;
      while (!controller.signal.aborted) {
        try {
          await followStream(url, controller.signal, apply);
          attempt = 0;
        } catch {
          attempt += 1;
        }
        if (controller.signal.aborted) break;
        await pause(retryDelayMs(attempt), controller.signal);
      }
    })();
    return () => controller.abort();
  }, [apply, kick, streaming, ticId, urlFor]);

  // Polls while busy or just pressed, slowly otherwise. Looks again as soon as the page is seen, or the network comes back.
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
    const again = () => {
      clearTimeout(timer);
      setKick((count) => count + 1);
      void tick();
    };
    const seen = () => {
      if (document.visibilityState === 'visible') again();
    };
    void tick();
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('online', again);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
      window.removeEventListener('online', again);
    };
  }, [refresh, picked]);

  return { view, live, error, setError, refresh, act, saving: sending > 0, loadConversation, missing };
}
