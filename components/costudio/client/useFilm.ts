'use client';

/**
 * The film on the screen. A change is applied to the copy at once and sent in order on the revision the screen last saw.
 * A refused change is not kept silently: the present film is shown and the person is told. A change the network did not take
 * waits, shows Offline, and goes when the connection returns. Other windows' changes are taken in when nothing here waits.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Job, Op, Project } from '@/lib/costudio/types';
import { change, history, placeLibraryEntry, readFilm, redo as redoOnServer, subscribe, undo as undoOnServer, type ChangeResult, type FilmEvent } from '../api';
import { applyOps } from '../model/applyOps';
import { drainQueue, type SendResult } from '../model/syncQueue';
import { isJobWork, isOwnRequest, isServerWork, markOwnRequest } from './ownRequests';

export type Sync = 'loading' | 'ready' | 'saving' | 'offline' | 'missing';

type Queued = { kind: 'change'; ops: Op[]; requestId: string; label?: string } | { kind: 'undo' | 'redo'; requestId: string } | { kind: 'place'; entry: string; shot: string; requestId: string };

export interface FilmView {
  project: Project | null;
  jobs: Job[];
  sync: Sync;
  notice: string | null;
  canUndo: boolean;
  canRedo: boolean;
  act: (ops: Op[], label?: string) => boolean;
  undo: () => void;
  redo: () => void;
  clearNotice: () => void;
  reload: () => Promise<void>;
  /** Uses a library entry in a shot. It waits its turn behind the edits still being saved, so neither makes the other out of date. */
  place: (entry: string, shot: string) => void;
  setJobs: (update: Job[] | ((prev: Job[]) => Job[])) => void;
}

const STALE = 'Another window changed this film first. The latest version is shown, and your last change was not kept.';
const OUTSIDE = 'Changed in another window. The latest version is shown.';

/** How often a change that could not reach the app is tried again. */
const RETRY_MS = 3000;

function newId(): string {
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function useFilm(id: string): FilmView {
  const [project, setProject] = useState<Project | null>(null);
  const [jobs, setJobsState] = useState<Job[]>([]);
  const [sync, setSync] = useState<Sync>('loading');
  const [notice, setNotice] = useState<string | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const latest = useRef<Project | null>(null);
  const serverRev = useRef(0);
  const queue = useRef<Queued[]>([]);
  const draining = useRef(false);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drainAgain = useRef<() => Promise<void>>(async () => {});
  const pendingReload = useRef<'quiet' | 'outside' | false>(false);

  const show = useCallback((next: Project) => {
    latest.current = next;
    setProject(next);
  }, []);

  const adopt = useCallback((next: Project) => {
    serverRev.current = next.rev;
    show(next);
  }, [show]);

  /**
   * Takes in the server's film after an undo or redo, and shows the changes still waiting behind it (the front of the queue is the
   * undo or redo itself). They are sent next, on the revision the server has now.
   */
  const adoptKeepingQueue = useCallback((next: Project) => {
    serverRev.current = next.rev;
    let shown = next;
    for (const waiting of queue.current.slice(1)) {
      if (waiting.kind !== 'change') continue;
      const applied = applyOps(shown, waiting.ops, newId);
      if (applied.ok) shown = applied.project;
    }
    show(shown);
  }, [show]);

  const refreshHistory = useCallback(() => {
    void history(id).then((h) => {
      setCanUndo(h.canUndo);
      setCanRedo(h.canRedo);
    }).catch(() => {});
  }, [id]);

  const reload = useCallback(async () => {
    // With an edit still waiting, the server's film is not the newest one: it is read when the queue has gone.
    const waits = () => {
      if (queue.current.length === 0) return false;
      pendingReload.current = pendingReload.current || 'quiet';
      return true;
    };
    if (waits()) return;
    const r = await readFilm(id);
    if (waits()) return;
    if ('missing' in r) {
      setSync('missing');
      return;
    }
    adopt(r.project);
    setJobsState(r.jobs);
    setSync('ready');
    refreshHistory();
  }, [id, adopt, refreshHistory]);

  const send = useCallback(async (item: Queued): Promise<SendResult> => {
    try {
      if (item.kind === 'change') {
        const r: ChangeResult = await change(id, { rev: serverRev.current, requestId: item.requestId, ops: item.ops, label: item.label });
        if (r.ok) {
          serverRev.current = r.rev;
          if (latest.current) latest.current = { ...latest.current, rev: r.rev };
          return 'ok';
        }
        // Not reached is not refused: the change waits, as it does when the request itself fails.
        if (r.why === 'offline') return 'offline';
        // Cleared in place: the run that sends the queue holds this same list, and must see it empty.
        queue.current.length = 0;
        if (r.project) adopt(r.project);
        if (r.why === 'missing') setSync('missing');
        setNotice(r.why === 'stale' ? STALE : r.detail);
        // A refusal that does not carry the film (the change does not fit it) leaves the copy on the screen with the refused change in it:
        // the film is read again, so the screen shows what the app holds.
        if (!r.project && r.why !== 'missing') void reload();
        refreshHistory();
        return 'stale';
      }
      if (item.kind === 'place') {
        const r = await placeLibraryEntry(id, { entry: item.entry, shot: item.shot, rev: serverRev.current, requestId: item.requestId });
        if (r.ok) adoptKeepingQueue(r.project);
        else if (r.why === 'offline') return 'offline';
        else {
          // Nothing of this was shown, so nothing is taken back: the edits behind it still go, on the film the server has now.
          setNotice(r.why === 'stale' ? STALE : r.detail);
          if (r.project) adoptKeepingQueue(r.project);
        }
        refreshHistory();
        return 'ok';
      }
      const r = await (item.kind === 'undo' ? undoOnServer : redoOnServer)(id, item.requestId);
      if (!r.ok) {
        if (r.why === 'offline') return 'offline';
        setNotice(r.detail);
        return 'ok';
      }
      // The changes made after this undo or redo are still waiting in the queue: they are kept, and shown again on the
      // film the server has now, so a press made while saving is never lost.
      adoptKeepingQueue(r.project);
      refreshHistory();
      return 'ok';
    } catch {
      return 'offline';
    }
  }, [id, adopt, adoptKeepingQueue, refreshHistory, reload]);

  const drain = useCallback(async () => {
    if (draining.current) return;
    draining.current = true;
    try {
      setSync('saving');
      const result = await drainQueue(queue.current, send);
      setSync(result === 'offline' ? 'offline' : 'ready');
      // A browser says "online" for the network, not for this Mac's own app starting again, so it is also tried every few seconds.
      if (retry.current) clearTimeout(retry.current);
      retry.current = result === 'offline' ? setTimeout(() => void drainAgain.current(), RETRY_MS) : null;
    } finally {
      draining.current = false;
    }
    if (queue.current.length === 0 && pendingReload.current) {
      const kind = pendingReload.current;
      pendingReload.current = false;
      void reload().then(() => {
        if (kind === 'outside') setNotice(OUTSIDE);
      });
    }
  }, [send, reload]);

  useEffect(() => {
    drainAgain.current = drain;
  }, [drain]);

  // The browser asks before the page is left only while an edit is waiting to be sent: never otherwise.
  useEffect(() => {
    const leaving = (e: BeforeUnloadEvent) => {
      if (!queue.current.some((q) => q.kind === 'change' || q.kind === 'place')) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', leaving);
    return () => window.removeEventListener('beforeunload', leaving);
  }, []);

  useEffect(() => {
    let live = true;
    void readFilm(id).then((r) => {
      if (!live) return;
      if ('missing' in r) return setSync('missing');
      adopt(r.project);
      setJobsState(r.jobs);
      setSync('ready');
      refreshHistory();
    }).catch(() => live && setSync('offline'));
    const online = () => void drain();
    // A page seen again tries the edits that did not go: the same as the connection coming back.
    const seen = () => {
      if (document.visibilityState === 'visible' && queue.current.length > 0) void drain();
    };
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', seen);
    const stop = subscribe(id, (e: FilmEvent) => {
      if (e.type === 'job') {
        setJobsState((prev) => [...prev.filter((j) => j.id !== e.job.id), e.job]);
        return;
      }
      if (e.type === 'chat') return; // The chat screen reads its own chat when this changes.
      if (isOwnRequest(e.requestId)) return;
      // The agent's change is told in its own chat beside the film, so it is no surprise from another window.
      const quiet = e.by === 'agent' || isServerWork(e.requestId) || isJobWork(e.requestId);
      if (queue.current.length > 0) {
        // A change is being sent: the film is taken in once the queue has gone, so nothing here is overwritten.
        if (quiet || e.rev > serverRev.current) pendingReload.current = pendingReload.current || (quiet ? 'quiet' : 'outside');
        return;
      }
      if (e.rev > serverRev.current) {
        if (quiet) void reload();
        else void reload().then(() => setNotice(OUTSIDE));
      }
    });
    return () => {
      live = false;
      if (retry.current) clearTimeout(retry.current);
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', seen);
      stop();
    };
  }, [id, adopt, drain, reload, refreshHistory]);

  const act = useCallback((ops: Op[], label?: string): boolean => {
    const current = latest.current;
    if (!current) return false;
    const applied = applyOps(current, ops, newId);
    if (!applied.ok) {
      setNotice(applied.detail);
      return false;
    }
    show(applied.project);
    // A new change can be taken back at once, while it is still being saved. A new change also clears what could be put back.
    setCanUndo(true);
    setCanRedo(false);
    const requestId = newId();
    markOwnRequest(requestId);
    queue.current.push({ kind: 'change', ops, requestId, label });
    void drain();
    return true;
  }, [drain, show]);

  const step = useCallback((kind: 'undo' | 'redo') => {
    const requestId = newId();
    markOwnRequest(requestId);
    queue.current.push({ kind, requestId });
    void drain();
  }, [drain]);

  return {
    project,
    jobs,
    sync,
    notice,
    canUndo,
    canRedo,
    act,
    undo: () => step('undo'),
    redo: () => step('redo'),
    clearNotice: () => setNotice(null),
    reload,
    place: (entry: string, shot: string) => {
      const requestId = newId();
      markOwnRequest(requestId);
      queue.current.push({ kind: 'place', entry, shot, requestId });
      void drain();
    },
    setJobs: setJobsState,
  };
}
