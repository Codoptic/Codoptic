'use client';

import { Check, ChevronRight, Folder, FolderGit2, FolderPlus, House, Loader2, RotateCw, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Dialog, IconButton, Segmented } from '@/components/ui';
import type { FolderView, PhoneProject } from '@/lib/remote/types';
import { send } from './connection';

const ROW = 'flex min-h-[52px] min-w-0 flex-1 items-center gap-3 rounded-xl px-3 text-left active:bg-ink-800 disabled:opacity-50';
/** Long enough to stop typing, short enough to feel at once. */
const PAUSE_MS = 250;

interface Listing { path: string; folders: FolderView[]; more: boolean }

/** Folders from the Mac, or the reason it gave for not listing them. */
async function readFolders(query: string, signal: AbortSignal): Promise<Listing> {
  const answer = await fetch(`/api/phone/folders?${query}`, { signal });
  const value = (await answer.json().catch(() => null)) as (Listing & { error?: { message?: string } }) | null;
  if (!answer.ok || !value) throw new Error(value?.error?.message ?? 'Your Mac did not answer. Try again.');
  return value;
}

/**
 * Where a session works: a project used before, any folder of the Mac, or a new one. Works like the phone's own Files app:
 * a tap opens a folder, and the button at the bottom chooses the one that is open.
 */
export function FolderSheet({ projects, chosen, live, onChoose, onClose }: { projects: PhoneProject[]; chosen: string; live: boolean; onChoose: (project: PhoneProject) => void; onClose: () => void }) {
  const [view, setView] = useState<'recent' | 'mac'>(projects.length ? 'recent' : 'mac');
  const [at, setAt] = useState('');
  const [find, setFind] = useState('');
  const [listing, setListing] = useState<Listing | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  const [naming, setNaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const words = find.trim();
  const browsing = view === 'mac' && !words;

  useEffect(() => {
    if (!words && view !== 'mac') return;
    const stop = new AbortController();
    setListing(null);
    setProblem(null);
    const timer = setTimeout(() => {
      readFolders(words ? `find=${encodeURIComponent(words)}` : `path=${encodeURIComponent(at)}`, stop.signal).then(setListing, (error: Error) => {
        if (!stop.signal.aborted) setProblem(error.message);
      });
    }, words ? PAUSE_MS : 0);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [words, view, at, again]);

  const take = async (body: Record<string, unknown>) => {
    setBusy(true);
    setProblem(null);
    const result = await send('folders', body);
    setBusy(false);
    if (result.ok && result.project) onChoose(result.project);
    else if (!result.ok) setProblem(result.said);
  };
  const enter = (path: string) => {
    setFind('');
    setView('mac');
    setNaming(null);
    setAt(path);
  };

  const steps = at ? at.split('/') : [];
  const here = steps.at(-1) ?? 'Home';
  const recent = words ? projects.filter((item) => `${item.name} ${item.folder}`.toLowerCase().includes(words.toLowerCase())) : projects;
  // A search lists the projects used before on top, so they are not listed again below.
  const found = listing?.folders.filter((folder) => !words || !recent.some((item) => `${item.folder}/${item.name}` === `~/${folder.path}`)) ?? [];
  const actions = naming !== null ? (
    <form className="w-full space-y-3" onSubmit={(event) => { event.preventDefault(); if (naming.trim() && live) void take({ do: 'create', path: at, name: naming.trim() }); }}>
      <label className="block text-sm font-medium text-ink-200">New project in {here}
        <input data-autofocus autoFocus value={naming} maxLength={100} autoCapitalize="none" autoCorrect="off" onChange={(event) => setNaming(event.target.value)} placeholder="Name" className="mt-1.5 h-12 w-full rounded-xl border border-ink-600 bg-ink-950 px-3.5 text-base text-ink-100 placeholder:text-ink-400" />
      </label>
      <div className="flex gap-3"><Button className="min-h-11 flex-1" onClick={() => setNaming(null)}>Cancel</Button><Button type="submit" tone="go" filled className="min-h-11 flex-1" busy={busy} disabled={!live || !naming.trim()}>Create</Button></div>
    </form>
  ) : browsing ? (
    <div className="flex w-full items-center gap-3">
      <Button icon={FolderPlus} className="min-h-11 flex-1" disabled={!live || busy || !listing} onClick={() => { setProblem(null); setNaming(''); }}>New project</Button>
      <Button tone="go" filled className="min-h-11 min-w-0 flex-1" busy={busy} disabled={!live || !at || !listing} onClick={() => void take({ do: 'open', path: at })}><span className="truncate">{at ? `Use ${here}` : 'Open a folder'}</span></Button>
    </div>
  ) : undefined;

  return (
    <Dialog title="Choose a folder" onClose={onClose} actions={actions}>
      <div className="-mx-2 flex h-[56dvh] flex-col">
        <div className="shrink-0 space-y-3 px-2 pb-3">
          <div className="relative">
            <Search size={18} aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-400" />
            <input type="search" value={find} maxLength={100} autoCapitalize="none" autoCorrect="off" onChange={(event) => { setFind(event.target.value); setNaming(null); }} aria-label="Search your Mac’s folders" placeholder="Search your Mac" className="h-11 w-full rounded-xl border border-ink-600 bg-ink-950 pl-10 pr-11 text-base text-ink-100 placeholder:text-ink-400 [&::-webkit-search-cancel-button]:hidden" />
            {find && <button type="button" aria-label="Clear the search" onClick={() => setFind('')} className="absolute right-0 top-0 inline-flex h-11 w-11 items-center justify-center text-ink-400"><X size={18} aria-hidden /></button>}
          </div>
          {!words && projects.length > 0 && <Segmented label="Where to look" value={view} options={[{ id: 'recent', label: 'Recent' }, { id: 'mac', label: 'This Mac' }]} onChange={(next) => { setView(next); setNaming(null); }} className="w-full" />}
          {browsing && (
            <nav aria-label="Open folder" className="-mx-1 flex items-center overflow-x-auto [scrollbar-width:none]">
              <button type="button" aria-label="Home" aria-current={!at ? 'page' : undefined} onClick={() => enter('')} className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg active:bg-ink-800 ${at ? 'text-accent' : 'text-ink-100'}`}><House size={18} aria-hidden /></button>
              {steps.map((name, index) => (
                <span key={index} className="flex shrink-0 items-center">
                  <ChevronRight size={16} aria-hidden className="text-ink-500" />
                  <button type="button" aria-current={index === steps.length - 1 ? 'page' : undefined} onClick={() => enter(steps.slice(0, index + 1).join('/'))} className={`min-h-11 max-w-[45vw] truncate rounded-lg px-2 text-sm active:bg-ink-800 ${index === steps.length - 1 ? 'font-semibold text-ink-100' : 'text-accent'}`}>{name}</button>
                </span>
              ))}
            </nav>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {(words || view === 'recent') && recent.length > 0 && (
            <ul aria-label="Recent">
              {recent.slice(0, words ? 5 : 40).map((item) => (
                <li key={item.id} className="flex"><button type="button" onClick={() => onChoose(item)} className={ROW}>
                  <FolderGit2 size={20} aria-hidden className="shrink-0 text-accent" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-base leading-6 text-ink-100">{item.name}</span><span className="block truncate text-[13px] leading-5 text-ink-400">{item.folder}</span></span>
                  {item.id === chosen && <Check size={20} aria-label="Chosen" className="shrink-0 text-accent" />}
                </button></li>
              ))}
            </ul>
          )}
          {problem && <div role="alert" className="space-y-2 px-3 py-2"><p className="text-base leading-6 text-danger">{problem}</p>{!listing && <IconButton icon={RotateCw} className="!h-11 !w-11" tone="warn" label="Try again" tip="List the folders again" onClick={() => setAgain((count) => count + 1)} />}</div>}
          {(words || view === 'mac') && !listing && !problem && <p role="status" className="flex items-center gap-2 px-3 py-4 text-sm text-ink-400"><Loader2 size={16} aria-hidden className="motion-safe:animate-spin" />{words ? 'Searching' : 'Opening'}…</p>}
          {listing && (words || view === 'mac') && (
            <ul aria-label={words ? 'Found' : here}>
              {found.map((folder) => {
                const Icon = folder.repo ? FolderGit2 : Folder;
                return (
                  <li key={folder.path} className="flex items-center">
                    <button type="button" onClick={() => enter(folder.path)} className={ROW}>
                      <Icon size={20} aria-hidden className={`shrink-0 ${folder.repo ? 'text-accent' : 'text-ink-400'}`} />
                      <span className="min-w-0 flex-1"><span className="block truncate text-base leading-6 text-ink-100">{folder.name}</span>{words && <span className="block truncate text-[13px] leading-5 text-ink-400">~/{folder.path.split('/').slice(0, -1).join('/')}</span>}</span>
                      {!folder.repo && <ChevronRight size={18} aria-hidden className="shrink-0 text-ink-500" />}
                    </button>
                    {folder.repo && <IconButton icon={Check} tone="go" className="!h-11 !w-11 shrink-0" label={`Use ${folder.name}`} tip={`Open ${folder.name}`} disabled={!live || busy} onClick={() => void take({ do: 'open', path: folder.path })} />}
                  </li>
                );
              })}
            </ul>
          )}
          {listing && !listing.folders.length && (words ? !recent.length && <p className="px-3 py-4 text-base text-ink-300">No folder is called that.</p> : browsing && <p className="px-3 py-4 text-base text-ink-300">No folders inside.</p>)}
          {listing?.more && <p className="px-3 py-3 text-sm text-ink-400">{words ? 'There may be more. Add to the name to narrow it down.' : 'Only the first 500 are shown. Search for the others.'}</p>}
        </div>
      </div>
    </Dialog>
  );
}
