'use client';

import { RotateCw } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { IconButton } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import { requestId } from '../connection';

/** The phone's settings pages: one read on open, and one request per change. A change is never retried by itself: a key or a
 * switch is sent once, and the page says what happened. */

export type Loaded<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed'; said: string };

/** Reads one settings page. Locked: the page reloads to the lock. */
export async function readPage<T>(page: string, query = ''): Promise<{ ok: true; value: T } | { ok: false; said: string }> {
  try {
    const answer = await fetch(`/api/phone/settings/${page}${query}`, { cache: 'no-store' });
    if (answer.status === 401) {
      location.reload();
      return { ok: false, said: 'Unlock Codoptic to go on.' };
    }
    const value = (await answer.json().catch(() => null)) as T & { error?: { message?: string } };
    if (!answer.ok || !value) return { ok: false, said: value?.error?.message ?? 'Your Mac did not answer.' };
    return { ok: true, value };
  } catch {
    return { ok: false, said: 'No answer from your Mac. Check the connection and try again.' };
  }
}

/** Loads a page on open and again on "Try again". */
export function useReadPage<T>(page: string, query = ''): { loaded: Loaded<T>; reload: () => void; set: (update: (value: T) => T) => void } {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: 'loading' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    void readPage<T>(page, query).then((result) => {
      if (!live) return;
      setLoaded(result.ok ? { state: 'ready', value: result.value } : { state: 'failed', said: result.said });
    });
    return () => {
      live = false;
    };
  }, [page, query, tick]);
  const reload = useCallback(() => {
    setLoaded({ state: 'loading' });
    setTick((now) => now + 1);
  }, []);
  const set = useCallback((update: (value: T) => T) => setLoaded((now) => (now.state === 'ready' ? { state: 'ready', value: update(now.value) } : now)), []);
  return { loaded, reload, set };
}

/** Sends one change. Returns the Mac's words. A lost line returns what to do, and the page keeps what was typed. */
export async function changePage(page: string, body: Record<string, unknown>, name: string = requestId()): Promise<ActResult> {
  try {
    const answer = await fetch(`/api/phone/settings/${page}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, requestId: name }) });
    if (answer.status === 401) {
      location.reload();
      return { ok: false, code: 'locked', said: 'Unlock Codoptic to go on.' };
    }
    const value = (await answer.json().catch(() => null)) as ActResult | null;
    if (value && typeof value.ok === 'boolean') return value;
    return { ok: false, code: 'failed', said: 'Your Mac did not answer. Nothing was changed.' };
  } catch {
    return { ok: false, code: 'no_line', said: 'No answer from your Mac, so it may not have been saved. Check before you change it again.' };
  }
}

/** The plain sentence shown under a control when its change did not save. */
export function Said({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return <p role="alert" className="text-[13px] leading-5 text-danger">{text}</p>;
}

/** Loading, failed (with Try again) and the page itself. */
export function PageState<T>({ loaded, reload, children }: { loaded: Loaded<T>; reload: () => void; children: (value: T) => ReactNode }) {
  if (loaded.state === 'loading') return <p role="status" className="text-base text-ink-300">Loading…</p>;
  if (loaded.state === 'failed') {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-base text-danger">{loaded.said}</p>
        <IconButton icon={RotateCw} className="!h-11 !w-11" tone="warn" label="Try again" tip="Load this page again" onClick={reload} />
      </div>
    );
  }
  return <>{children(loaded.value)}</>;
}
