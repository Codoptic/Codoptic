'use client';

/**
 * The design on the screen. A change is applied to the copy at once and sent to the server one request at a time, in order.
 * If the network drops, unsent changes wait and go when the connection returns. If the server refuses one because someone
 * else changed the same part, the server's present state is shown and the person is told, so nothing is silently lost.
 */
import { useFadingNotice } from './useFadingNotice';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeResult, Design, DesignOp } from '@/lib/codesign/types';
import { getDesign, redo as redoOnServer, sendChange, undo as undoOnServer } from './api';
import { newRequestId, planChange } from './planChange';
import { canPutBack, canTakeBack } from './undoState';

export type Sync = 'loading' | 'ready' | 'saving' | 'offline' | 'missing';

interface Queued { run: () => Promise<boolean>; }

/** How often unsent changes are tried again while the app does not answer. */
export const RETRY_MS = 3000;

export function useDesign(id: string) {
  const [design, setDesign] = useState<Design | null>(null);
  const [sync, setSync] = useState<Sync>('loading');
  const [notice, setNotice] = useState<string | null>(null);
  // A notice goes by itself after six seconds; a conflict message is longer, so it gets the same time to be read.
  useFadingNotice(notice, () => setNotice(null), 6000);
  const latest = useRef<Design | null>(null);
  /** The last revision the server confirmed. Each queued change is sent on top of it, so a run of changes never refuses itself. */
  const serverRevision = useRef(0);
  const queue = useRef<Queued[]>([]);
  const draining = useRef(false);
  const ownRequests = useRef(new Set<string>());
  /** True while the person is mid-gesture (a drag, a text edit). Other people's changes wait until it ends. */
  const holding = useRef(false);
  const waiting = useRef(false);
  /** The next try of unsent changes, when the app did not answer. */
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drainAgain = useRef<() => Promise<void>>(async () => {});

  const show = useCallback((next: Design) => {
    latest.current = next;
    setDesign(next);
  }, []);

  /** Takes the server's copy as the confirmed one, and shows it. */
  const adopt = useCallback((next: Design) => {
    serverRevision.current = next.revision;
    show(next);
  }, [show]);

  const reload = useCallback(async () => {
    const { status, body } = await getDesign(id);
    if (status === 404 || !('design' in body)) {
      setSync('missing');
      return;
    }
    adopt(body.design);
    setSync('ready');
  }, [id, adopt]);

  /** Sends the queue in order. Stops at the first network failure, which is kept for the next try. */
  const drain = useCallback(async () => {
    if (draining.current) return;
    draining.current = true;
    try {
      while (queue.current.length) {
        setSync('saving');
        let ok: boolean;
        try {
          ok = await queue.current[0]!.run();
        } catch {
          // The app did not answer: the changes wait here, and are tried again in a few seconds (and when the connection returns).
          setSync('offline');
          if (retry.current) clearTimeout(retry.current);
          retry.current = setTimeout(() => void drainAgain.current(), RETRY_MS);
          return;
        }
        if (!ok) return;
        queue.current.shift();
      }
      if (retry.current) clearTimeout(retry.current);
      retry.current = null;
      setSync('ready');
    } finally {
      draining.current = false;
    }
  }, []);

  useEffect(() => {
    drainAgain.current = drain;
  }, [drain]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { status, body } = await getDesign(id);
      if (cancelled) return;
      if (status === 404 || !('design' in body)) return setSync('missing');
      adopt(body.design);
      setSync('ready');
    })().catch(() => !cancelled && setSync('offline'));
    const online = () => void drain();
    window.addEventListener('online', online);
    return () => {
      cancelled = true;
      if (retry.current) clearTimeout(retry.current);
      window.removeEventListener('online', online);
    };
  }, [id, adopt, drain]);

  /** Another window or the agent changed this design: take the server's copy when nothing here is waiting to go. */
  useEffect(() => {
    const source = new EventSource(`/api/codesign/${id}/events`);
    source.addEventListener('change', (event) => {
      const data = JSON.parse((event as MessageEvent<string>).data) as { revision: number; requestId: string };
      if (ownRequests.current.has(data.requestId)) return;
      if (holding.current) {
        waiting.current = true;
        return;
      }
      if (!queue.current.length && data.revision > (latest.current?.revision ?? 0)) void reload();
    });
    return () => source.close();
  }, [id, reload]);

  /** Holds other people's changes while the person is mid-gesture. When the gesture ends, a waiting change is taken in. */
  const hold = useCallback((on: boolean) => {
    holding.current = on;
    if (!on && waiting.current) {
      waiting.current = false;
      void reload();
    }
  }, [reload]);

  const refuse = useCallback(async (result: Extract<ChangeResult, { ok: false }>) => {
    queue.current = [];
    if (result.why === 'stale' && 'design' in result) {
      adopt(result.design);
      setNotice('Someone else changed this part at the same time. Your change was not kept, and the present state is shown.');
    } else {
      setNotice(result.detail);
      await reload();
    }
  }, [reload, adopt]);

  // Whether there is a step to take back: true at once after a change here, and read from the history once it is stored.
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  /** Applies at once; sends in the background. `merge` joins a run of changes with the same key into one History step. Returns false when the change does not fit the design. */
  const act = useCallback((ops: DesignOp[], label?: string, merge?: string): boolean => {
    const current = latest.current;
    if (!current) return false;
    const plan = planChange(current, ops, newRequestId(), label, merge);
    if (!plan.ok) {
      setNotice(plan.detail);
      return false;
    }
    show(plan.next);
    setCanUndo(true);
    setCanRedo(false);
    ownRequests.current.add(plan.request.requestId);
    queue.current.push({
      run: async () => {
        // Sent on top of the last confirmed revision, which the queue keeps up to date. The check is on what it touches.
        const { body } = await sendChange(id, { ...plan.request, base: serverRevision.current });
        const result = body as ChangeResult;
        if (result.ok) {
          serverRevision.current = result.revision;
          latest.current = latest.current ? { ...latest.current, revision: result.revision } : latest.current;
          return true;
        }
        // Someone changed the design first: put this step on top of their version, once, so the person's edit is kept.
        if (result.why === 'stale' && 'design' in result) {
          const again = planChange(result.design, ops, newRequestId(), label);
          if (again.ok) {
            show(again.next);
            ownRequests.current.add(again.request.requestId);
            const retry = (await sendChange(id, again.request)).body as ChangeResult;
            if (retry.ok) {
              latest.current = latest.current ? { ...latest.current, revision: retry.revision } : latest.current;
              setNotice('Someone changed this design too. Your change was put on top of their version.');
              return true;
            }
          }
        }
        await refuse(result);
        return false;
      },
    });
    void drain();
    return true;
  }, [drain, id, refuse, show]);

  const revision = design?.revision;
  useEffect(() => {
    // The history is read once a change is stored. Read while it was on its way, it had no such step yet, and Take back went grey.
    if (sync !== 'ready') return;
    let live = true;
    fetch(`/api/codesign/${id}/history`)
      .then((r) => (r.ok ? r.json() : { entries: [] }))
      .then((b: { entries?: Array<{ undoes?: number; redoes?: number }> }) => {
        if (live) {
          setCanUndo(canTakeBack(b.entries ?? []));
          setCanRedo(canPutBack(b.entries ?? []));
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id, revision, sync]);

  /** Undo and redo are the server's own steps, so they run after anything still waiting to go. */
  const step = useCallback((kind: 'undo' | 'redo') => {
    const requestId = newRequestId();
    ownRequests.current.add(requestId);
    queue.current.push({
      run: async () => {
        const call = kind === 'undo' ? undoOnServer : redoOnServer;
        const { body } = await call(id, requestId);
        if (!(body as ChangeResult).ok) {
          setNotice(kind === 'undo' ? 'Nothing to take back.' : 'Nothing to put back.');
        }
        await reload();
        return true;
      },
    });
    void drain();
  }, [drain, id, reload]);

  return {
    hold,
    design,
    sync,
    notice,
    /** Shows a short note to the person, as a sync or a conflict does. */
    say: (text: string) => setNotice(text),
    clearNotice: () => setNotice(null),
    act,
    undo: () => step('undo'),
    redo: () => step('redo'),
    canUndo,
    canRedo,
  };
}
