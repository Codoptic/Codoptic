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
  request: (shot: string) => Promise<void>;
  yes: () => Promise<void>;
  stop: () => Promise<void>;
}

export function useClipSetup(filmId: string): ClipControl {
  const [view, setView] = useState<ClipSetupView | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [pendingShot, setPendingShot] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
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

  const queue = useCallback(async (shot: string) => {
    const r = await makeClip(filmId, shot);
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
    pending.current = null;
    setPendingShot(null);
    setPanelOpen(false);
    void queue(shot);
  }, [view, queue]);

  const request = useCallback(async (shot: string) => {
    setNote(null);
    let current = view;
    if (!current) {
      current = await read();
      if (!current) {
        setNote('Could not read the clip set-up on this Mac.');
        return;
      }
    }
    if (current.state === 'ready') return queue(shot);
    if (current.state === 'cannot') return setNote(current.why ?? 'This Mac cannot make clips.');
    pending.current = shot;
    setPendingShot(shot);
    setPanelOpen(true);
  }, [view, read, queue]);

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
    yes,
    stop,
  };
}
