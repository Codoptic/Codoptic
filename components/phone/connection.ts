'use client';

import { bytesToBase64 } from '@/components/code-space/pictures/pictureDraft';
import type { Transcribe } from '@/components/code-space/voice/useVoiceInput';
import { startAuthentication } from '@simplewebauthn/browser';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActResult, FeedItem, FeedUpdate, HomeView, GoalProgress, PlanStep } from '@/lib/remote/types';

/** The phone's line to the Mac: one live stream, and one request for each thing the person does. */

export type Line = 'connecting' | 'live' | 'waiting';
const SILENT_MS = 40_000;
/** A visible page with a live line says it is in use this often, so the phone locks only after it is left alone. */
const IN_USE_MS = 60_000;
const RETRY_MS = [500, 1_500, 4_000, 10_000, 20_000];

export interface RunFeedState { runId: string; items: FeedItem[]; plan: PlanStep[]; goal?: GoalProgress; loaded: boolean; missing?: boolean }

export function usePhoneLine(runId: string | null): { line: Line; heardAt: number | null; home: HomeView | null; feed: RunFeedState | null; reconnect: () => void } {
  const [line, setLine] = useState<Line>('connecting');
  const [heardAt, setHeardAt] = useState<number | null>(null);
  const [home, setHome] = useState<HomeView | null>(null);
  const [feed, setFeed] = useState<RunFeedState | null>(null);
  const again = useRef<() => void>(() => undefined);

  useEffect(() => {
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    let heard = Date.now();
    let ended = false;
    setFeed(runId ? { runId, items: [], plan: [], loaded: false } : null);

    const note = () => {
      heard = Date.now();
      tries = 0;
      setHeardAt(heard);
      setLine('live');
    };
    const on = (name: string, read: (value: unknown) => void) => source!.addEventListener(name, (event) => {
      note();
      read(JSON.parse((event as MessageEvent<string>).data));
    });
    const open = () => {
      clearTimeout(timer);
      source?.close();
      if (ended || document.hidden) return;
      heard = Date.now();
      source = new EventSource(`/api/phone/stream${runId ? `?run=${encodeURIComponent(runId)}` : ''}`);
      on('ping', () => undefined);
      on('home', (value) => setHome(value as HomeView));
      on('missing', () => setFeed((now) => now && { ...now, loaded: true, missing: true }));
      on('feed', (value) => {
        const update = value as FeedUpdate;
        setFeed((now) => {
          if (!now || now.runId !== update.runId) return now;
          const items = update.reset ? update.items : merge(now.items, update.items);
          return { ...now, items, plan: update.plan ?? (update.reset ? [] : now.plan), goal: update.goal ?? (update.reset ? undefined : now.goal), loaded: true, missing: false };
        });
      });
      source.onerror = () => void retry();
      inUse();
    };
    const retry = async () => {
      source?.close();
      source = null;
      if (ended || document.hidden) return;
      setLine('waiting');
      // Locked, or removed on the Mac: the page itself then shows the lock.
      const me = (await fetch('/auth/me').then((answer) => (answer.ok ? answer.json() : null)).catch(() => null)) as { unlocked?: boolean } | null;
      if (me?.unlocked === false) return location.reload();
      clearTimeout(timer);
      timer = setTimeout(open, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
    };
    again.current = () => { tries = 0; open(); };
    // A phone puts pages to sleep. Coming back starts from the whole picture again.
    const seen = () => {
      if (document.hidden) {
        source?.close();
        source = null;
        clearTimeout(timer);
      } else open();
    };
    const watch = setInterval(() => {
      if (source && Date.now() - heard > SILENT_MS) void retry();
    }, 5_000);
    const inUse = () => {
      if (source && !document.hidden) void fetch('/api/phone/seen', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => undefined);
    };
    const beat = setInterval(inUse, IN_USE_MS);
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('online', open);
    open();
    return () => {
      ended = true;
      source?.close();
      clearTimeout(timer);
      clearInterval(watch);
      clearInterval(beat);
      document.removeEventListener('visibilitychange', seen);
      window.removeEventListener('online', open);
    };
  }, [runId]);

  return { line, heardAt, home, feed, reconnect: useCallback(() => again.current(), []) };
}

/** The run's items with the changed ones in place. Nothing is cut from the top: a long run's first steps stay where the person can read them. */
export function merge(items: FeedItem[], changed: FeedItem[]): FeedItem[] {
  if (!changed.length) return items;
  const next = [...items];
  for (const item of changed) {
    const at = next.findIndex((known) => known.id === item.id);
    if (at < 0) next.push(item);
    else next[at] = item;
  }
  return next;
}

const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** How long one request may take before the line is given up on for it. A slow line that answers later is still counted once. */
export const ANSWER_MS = 20_000;
/** A slow line still gets the bytes through: 30 KB a second on top of the limit, so a picture is not cut off half-sent. */
export const answerLimitFor = (bytes: number): number => ANSWER_MS + Math.ceil(bytes / 30);

async function post<T>(path: string, body: unknown, signal?: AbortSignal, limitMs?: number): Promise<{ status: number; value: T | null }> {
  // A button's request is abandoned after its limit, so it can never spin for ever. Other requests keep their own pace.
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener('abort', stop);
  const timer = limitMs ? setTimeout(stop, limitMs) : undefined;
  try {
    const answer = await fetch(path, { method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: answer.status, value: (await answer.json().catch(() => null)) as T | null };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

type Failure = { error?: { message?: string } };

/** Tries of one press before the phone says it does not know. The same name each time, so the Mac answers it once. */
export const TRIES = 3;

/** Sends one press of a button. Sent again under the same name when the line drops or does not answer in time. */
export async function send(path: 'act' | 'start' | 'folders', body: Record<string, unknown>, name: string = requestId()): Promise<ActResult> {
  const full = { ...body, requestId: name };
  const limit = answerLimitFor(JSON.stringify(full).length);
  for (let attempt = 0; ; attempt++) {
    try {
      const { status, value } = await post<ActResult & Failure>(`/api/phone/${path}`, full, undefined, limit);
      if (status === 401) {
        location.reload();
        return { ok: false, code: 'locked', said: 'Unlock Codoptic to go on.' };
      }
      if (value && typeof value.ok === 'boolean') return value;
      return { ok: false, code: 'failed', said: (value as Failure | null)?.error?.message ?? 'Your Mac did not answer. Nothing was sent.' };
    } catch {
      if (attempt >= TRIES - 1) return { ok: false, code: 'no_line', said: 'No answer from your Mac, so it may not have arrived. Check before you send it again.' };
      await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
    }
  }
}

export { requestId };

/** A recording as text. Sent as JSON, the only kind of body the way to the Mac takes. */
export const phoneTranscribe: Transcribe = async (recording, signal) => {
  const data = bytesToBase64(new Uint8Array(await recording.arrayBuffer()));
  const { status, value } = await post<{ text?: string; error?: string | { message?: string } }>('/api/phone/transcribe', { type: recording.type || 'audio/webm', data }, signal);
  if (status === 401) location.reload();
  return { ok: status === 200, text: value?.text, error: typeof value?.error === 'string' ? value.error : value?.error?.message };
};

/** Checks the passkey for one waiting request. Returns what went wrong, or null. */
export async function confirmWithPasskey(request: string): Promise<string | null> {
  try {
    const asked = await post<{ challengeId: string; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] } & Failure>('/auth/confirm/options', { request });
    if (asked.status !== 200 || !asked.value) return asked.value?.error?.message ?? 'Your Mac did not answer. Nothing was approved.';
    const response = await startAuthentication({ optionsJSON: asked.value.options });
    const checked = await post<Failure>('/auth/confirm/verify', { request, challengeId: asked.value.challengeId, response });
    return checked.status === 200 ? null : (checked.value?.error?.message ?? 'The passkey was not accepted. Nothing was approved.');
  } catch (error) {
    return error instanceof Error && error.name === 'NotAllowedError' ? 'Cancelled. Nothing was approved.' : 'The passkey could not be checked. Nothing was approved.';
  }
}

export const lock = async (): Promise<void> => {
  await post('/auth/lock', {}).catch(() => null);
  location.reload();
};
