'use client';

import Link from 'next/link';
import { MoreHorizontal, Search } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { DesignSummary } from '@/lib/codesign/store';
import { duplicateDesign, renameDesign, restoreDesign, thumbUrl, trashDesign } from './homeClient';
import { CardPicture } from './CardPicture';
import { editedWords, filterDesigns } from './homeModel';

const UNDO_MS = 8000;

/** Your designs, newest first, with a picture of the first board, search, and rename, copy and move to trash (with undo). */
export function RecentDesigns({ designs, onChanged }: { designs: DesignSummary[]; onChanged: () => void }) {
  const [query, setQuery] = useState('');
  // Read once when the list mounts, so the words do not change on every render.
  const [now] = useState(() => Date.now());
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [trashed, setTrashed] = useState<{ id: string; title: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const searchId = useId();
  const shown = filterDesigns(designs, query);

  useEffect(() => {
    if (!trashed) return;
    const timer = setTimeout(() => setTrashed(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [trashed]);

  const move = async (d: DesignSummary) => {
    setMenuFor(null);
    const res = await trashDesign(d.id);
    if (!res.ok) {
      setMessage(res.error);
      return;
    }
    setTrashed({ id: d.id, title: d.title });
    onChanged();
  };

  const undo = async () => {
    if (!trashed) return;
    const res = await restoreDesign(trashed.id);
    setTrashed(null);
    setMessage(res.ok ? null : res.error);
    onChanged();
  };

  const copy = async (d: DesignSummary) => {
    setMenuFor(null);
    const res = await duplicateDesign(d.id);
    setMessage(res.ok ? null : res.error);
    onChanged();
  };

  const saveRename = async (d: DesignSummary) => {
    if (!renaming) return;
    const res = await renameDesign(d.id, d.revision, renaming.title);
    setRenaming(null);
    setMessage(res.ok ? null : res.error);
    onChanged();
  };

  return (
    <section aria-label="Your designs" className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-ink-100">Your designs</h2>
        <label htmlFor={searchId} className="relative flex min-h-11 w-full items-center sm:w-auto">
          <span className="sr-only">Search designs</span>
          <Search size={16} strokeWidth={1.8} aria-hidden className="pointer-events-none absolute left-3 text-ink-400" />
          <input id={searchId} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search designs" className="h-11 w-full rounded-lg sm:w-64 border border-ink-700 bg-ink-950 pl-9 pr-3 text-sm text-ink-100 placeholder:text-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" />
        </label>
      </div>

      {message ? <p role="alert" className="text-sm text-red-300">{message}</p> : null}

      {designs.length === 0 ? (
        <p className="rounded-xl border border-dashed border-ink-700 p-6 text-sm text-ink-400">Designs you make here are kept on this Mac. Start one above, and it appears here with a picture of its first board.</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-ink-400">No designs match “{query.trim()}”.</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((d) => (
            <li key={d.id} className="relative grid gap-2">
              <Link href={`/codesign/${d.id}`} aria-label={`Open ${d.title}, ${d.boards} ${d.boards === 1 ? 'board' : 'boards'}, ${editedWords(d.updatedAt, now)}`} className="group block overflow-hidden rounded-xl border border-ink-700 bg-ink-950 hover:border-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                <CardPicture src={thumbUrl(d.id, d.revision)} boards={d.boards} title={d.title} />
              </Link>
              <div className="flex items-start gap-2">
                {renaming?.id === d.id ? (
                  <form className="flex min-w-0 flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); void saveRename(d); }}>
                    <input aria-label={`Name for ${d.title}`} value={renaming.title} onChange={(e) => setRenaming({ id: d.id, title: e.target.value })} maxLength={200} autoFocus className="h-11 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-2 text-sm text-ink-100" />
                    <button type="submit" className="h-11 rounded-md bg-accent px-3 text-sm font-medium text-ink-950">Save</button>
                    <button type="button" onClick={() => setRenaming(null)} className="h-11 rounded-md px-3 text-sm text-ink-300 hover:bg-ink-800">Cancel</button>
                  </form>
                ) : (
                  <Link href={`/codesign/${d.id}`} className="min-w-0 flex-1 py-2">
                    <span className="block truncate text-sm font-medium text-ink-100">{d.title}</span>
                    <span className="block text-xs text-ink-400">{d.boards} {d.boards === 1 ? 'board' : 'boards'} · {editedWords(d.updatedAt, now)}</span>
                  </Link>
                )}
                <button type="button" aria-label={`Actions for ${d.title}`} aria-haspopup="menu" aria-expanded={menuFor === d.id} onClick={() => setMenuFor(menuFor === d.id ? null : d.id)} className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-300 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                  <MoreHorizontal size={18} strokeWidth={1.8} aria-hidden />
                </button>
              </div>
              {menuFor === d.id ? (
                <div role="menu" aria-label={`Actions for ${d.title}`} className="absolute right-0 top-14 z-10 grid min-w-44 rounded-lg border border-ink-700 bg-ink-900 p-1 shadow-lg">
                  <button role="menuitem" type="button" onClick={() => { setMenuFor(null); setRenaming({ id: d.id, title: d.title }); }} className="min-h-11 rounded-md px-3 text-left text-sm text-ink-100 hover:bg-ink-800">Rename</button>
                  <button role="menuitem" type="button" onClick={() => void copy(d)} className="min-h-11 rounded-md px-3 text-left text-sm text-ink-100 hover:bg-ink-800">Duplicate</button>
                  <button role="menuitem" type="button" onClick={() => void move(d)} className="min-h-11 rounded-md px-3 text-left text-sm text-red-300 hover:bg-ink-800">Move to trash</button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {trashed ? (
        <div role="status" className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-4 rounded-xl border border-ink-700 bg-ink-900 px-4 py-3 text-sm text-ink-100 shadow-lg">
          <span>“{trashed.title}” is in the trash.</span>
          <button type="button" onClick={() => void undo()} className="min-h-11 rounded-md px-3 font-medium text-accent hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">Undo</button>
        </div>
      ) : null}
    </section>
  );
}
