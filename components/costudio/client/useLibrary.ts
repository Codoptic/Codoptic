'use client';

/**
 * The library on the screen: its entries, with a rename, a save, and a removal that can be taken back. A removal waits a few
 * seconds before it is sent, so "Undo" can take it back; a film that used the entry keeps its own copy either way.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { listLibrary, removeLibraryEntry, renameLibraryEntry, saveShotToLibrary, type LibraryItem } from '../api';

/** How long a removal can be taken back before it is sent. */
export const REMOVE_UNDO_MS = 6000;

export interface LibraryView {
  entries: LibraryItem[];
  limit: number;
  loaded: boolean;
  /** A line for the person when something failed or was refused, else null. */
  notice: string | null;
  /** Entries removed on this screen and waiting to be sent. Their names are kept for the Undo line. */
  pending: LibraryItem | null;
  save: (filmId: string, shot: string, kind: LibraryItem['kind'], name: string) => Promise<boolean>;
  rename: (id: string, name: string) => Promise<void>;
  remove: (id: string) => void;
  undoRemove: () => void;
  clearNotice: () => void;
  reload: () => Promise<void>;
}

export function useLibrary(): LibraryView {
  const [entries, setEntries] = useState<LibraryItem[]>([]);
  const [limit, setLimit] = useState(200);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<LibraryItem | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<LibraryItem | null>(null);

  const reload = useCallback(async () => {
    const r = await listLibrary();
    setEntries(r.entries);
    setLimit(r.limit);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void reload();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      // Leaving the page is not an Undo: a removal still waiting is sent now.
      const gone = pendingRef.current;
      pendingRef.current = null;
      if (gone) void removeLibraryEntry(gone.id);
    };
  }, [reload]);

  /** Sends the removal waiting on this screen, if any, and then shows the list without it. */
  const sendPending = useCallback(async () => {
    const gone = pendingRef.current;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pendingRef.current = null;
    setPending(null);
    if (!gone) return;
    const ok = await removeLibraryEntry(gone.id);
    if (!ok) setNotice('The entry could not be removed. It is still in the library.');
    await reload();
  }, [reload]);

  const remove = useCallback((id: string) => {
    // One removal waits at a time: a second removal sends the first one now.
    void sendPending().then(() => {
      const item = entries.find((e) => e.id === id) ?? null;
      if (!item) return;
      pendingRef.current = item;
      setPending(item);
      setEntries((list) => list.filter((e) => e.id !== id));
      timer.current = setTimeout(() => void sendPending(), REMOVE_UNDO_MS);
    });
  }, [entries, sendPending]);

  const undoRemove = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const back = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    if (back) setEntries((list) => [back, ...list.filter((e) => e.id !== back.id)]);
  }, []);

  const rename = useCallback(async (id: string, name: string) => {
    const r = await renameLibraryEntry(id, name);
    if (!r.ok) setNotice(r.detail);
    else setNotice(null);
    await reload();
  }, [reload]);

  const save = useCallback(async (filmId: string, shot: string, kind: LibraryItem['kind'], name: string) => {
    const r = await saveShotToLibrary(filmId, shot, kind, name);
    if (!r.ok) {
      setNotice(r.detail);
      return false;
    }
    setNotice(null);
    await reload();
    return true;
  }, [reload]);

  return { entries, limit, loaded, notice, pending, save, rename, remove, undoRemove, clearNotice: () => setNotice(null), reload };
}
