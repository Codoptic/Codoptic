'use client';

/**
 * The one-time set-up of the local clip maker, and the clip a person asked for while it was not ready. The set-up is read once
 * when the screen opens; it is read again every few seconds only while it runs or while its panel is open. A clip asked for
 * before the set-up ends is queued once, when the set-up is ready, even if the panel has been shut.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { clipSetup, makeClip, startClipSetup, stopClipSetup } from '../api';
import type { ClipSetupView } from '@/lib/costudio/clips/view';

export const SETUP_POLL_MS = 4000;
const STOPPED = 'Stopped. Finished steps are kept. Press Yes to carry on.';
/** The shot whose clip waits is kept in this browser, so a reload does not lose it. */
const waitingKey = (filmId: string) => `costudio.waitingClip.${filmId}`;

function readWaiting(filmId: string): string | null {
  try {
    return window.localStorage.getItem(waitingKey(filmId));
  } catch {
    return null;
  }
}

/** How many parts the waiting shot is made in, kept with it so a reload still makes the whole shot. */
const waitingPartsKey = (filmId: string) => `costudio.waitingClipParts.${filmId}`;

function readWaitingParts(filmId: string): number {
  try {
    const parts = Number(window.localStorage.getItem(waitingPartsKey(filmId)));
    return Number.isInteger(parts) && parts >= 1 && parts <= 12 ? parts : 1;
  } catch {
    return 1;
  }
}

/** Returns whether the browser kept it. */
function writeWaiting(filmId: string, shot: string | null, parts: number): boolean {
  try {
    if (shot) {
      window.localStorage.setItem(waitingKey(filmId), shot);
      window.localStorage.setItem(waitingPartsKey(filmId), String(parts));
    } else {
      window.localStorage.removeItem(waitingKey(filmId));
      window.localStorage.removeItem(waitingPartsKey(filmId));
    }
    return Boolean(shot);
  } catch {
    // No storage (private mode): the clip still waits until the page is shut.
    return false;
  }
}

export interface ClipControl {
  view: ClipSetupView | null;
  panelOpen: boolean;
  /** The shot whose clip waits for the set-up to end, or null. */
  pendingShot: string | null;
  /** One plain sentence for the person: a refusal, the reason it cannot run, or that it was stopped. */
  note: string | null;
  openPanel: () => void;
  closePanel: () => void;
  /** Asks for a clip of one shot: queued now when ready, otherwise kept until the set-up ends and the panel opens. */
  request: (shot: string, parts?: number) => Promise<void>;
  /** Drops the clip that waits for the set-up, so it is never made by itself. */
  cancelWaiting: () => void;
  yes: () => Promise<void>;
  stop: () => Promise<void>;
}

export function useClipSetup(filmId: string): ClipControl {
  const [view, setView] = useState<ClipSetupView | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [pendingShot, setPendingShotState] = useState<string | null>(() => readWaiting(filmId));
  const [note, setNote] = useState<string | null>(null);
  const pending = useRef<string | null>(pendingShot);
  // How many clips the waiting shot is made in; kept while the set-up runs, and one clip when the page was reloaded.
  const pendingParts = useRef(pendingShot !== null ? readWaitingParts(filmId) : 1);
  const kept = useRef(pendingShot !== null);
  const setPendingShot = useCallback((shot: string | null, parts = 1) => {
    pending.current = shot;
    pendingParts.current = parts;
    setPendingShotState(shot);
    kept.current = writeWaiting(filmId, shot, parts);
  }, [filmId]);
  const alive = useRef(true);

  const read = useCallback(async (): Promise<ClipSetupView | null> => {
    const v = await clipSetup().catch(() => null);
    if (alive.current && v) setView(v);
    return v;
  }, []);

  // One read when the screen opens. Nothing else reads it unless the set-up runs or its panel is open.
  useEffect(() => {
    alive.current = true;
    void clipSetup().then((v) => {
      if (!alive.current) return;
      if (v) setView(v);
      else setNote('Could not read the clip set-up on this Mac.');
    }).catch(() => alive.current && setNote('Could not read the clip set-up on this Mac.'));
    return () => {
      alive.current = false;
    };
  }, []);

  const queue = useCallback(async (shot: string, parts = 1) => {
    const r = parts > 1 ? await makeClip(filmId, shot, parts) : await makeClip(filmId, shot);
    if (alive.current) setNote(r.ok ? null : (r.detail ?? 'The clip could not be made.'));
  }, [filmId]);

  const polling = view?.state === 'settingUp' || panelOpen;
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => void read(), SETUP_POLL_MS);
    return () => clearInterval(timer);
  }, [polling, read]);

  // The clip that was asked for starts by itself once, when the set-up is ready.
  useEffect(() => {
    if (view?.state !== 'ready' || !pending.current) return;
    const shot = pending.current;
    // Read before the waiting shot is cleared below, which resets the count.
    const parts = pendingParts.current;
    // Another tab with this film may have started it, or it was cancelled there: what the browser keeps decides.
    const taken = kept.current && readWaiting(filmId) !== shot;
    if (!taken) setPendingShot(null);
    else {
      pending.current = null;
      setPendingShotState(null);
    }
    setPanelOpen(false);
    if (!taken) void queue(shot, parts);
  }, [view, queue, setPendingShot, filmId]);

  const request = useCallback(async (shot: string, parts = 1) => {
    setNote(null);
    let current = view;
    if (!current) {
      current = await read();
      if (!current) {
        setNote('Could not read the clip set-up on this Mac.');
        return;
      }
    }
    if (current.state === 'ready') return queue(shot, parts);
    if (current.state === 'cannot') return setNote(current.why ?? 'This Mac cannot make clips.');
    setPendingShot(shot, parts);
    setPanelOpen(true);
  }, [view, read, queue, setPendingShot]);

  const cancelWaiting = useCallback(() => {
    setPendingShot(null);
    setNote(null);
  }, [setPendingShot]);

  const yes = useCallback(async () => {
    setNote(null);
    const r = await startClipSetup();
    if (!alive.current) return;
    if (!r.ok) return setNote(r.detail ?? 'The set-up did not start.');
    await read();
  }, [read]);

  const stop = useCallback(async () => {
    await stopClipSetup();
    if (!alive.current) return;
    setNote(STOPPED);
    await read();
  }, [read]);

  return {
    view,
    panelOpen,
    pendingShot,
    note,
    openPanel: () => setPanelOpen(true),
    closePanel: () => setPanelOpen(false),
    request,
    cancelWaiting,
    yes,
    stop,
  };
}
