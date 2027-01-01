'use client';

import { useId, useState } from 'react';
import type { LibraryItem } from '../api';
import { libraryPictureUrl } from '../api';
import type { LibraryView } from '../client/useLibrary';
import { CommitText } from './Commit';

export const KIND_NAMES: Record<LibraryItem['kind'], string> = { person: 'Person', place: 'Place', look: 'Look' };
const LABEL = 'text-xs font-medium uppercase tracking-wide text-ink-400';
const BUTTON = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-600 px-3 text-sm text-ink-100 hover:border-ink-400 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-9';

/** A library entry's thumbnail, or a word when it has no picture. */
function Thumb({ item }: { item: LibraryItem }) {
  // A picture file that is gone shows a plain word, not the browser's broken-image mark.
  const [broken, setBroken] = useState(false);
  return item.asset && !broken ? (
    <img src={libraryPictureUrl(item.asset.hash)} alt="" loading="lazy" onError={() => setBroken(true)} className="h-12 w-16 shrink-0 rounded object-cover" />
  ) : (
    <span className="grid h-12 w-16 shrink-0 place-items-center rounded bg-ink-800 text-[10px] text-ink-400" aria-hidden>{item.asset ? 'No picture' : 'Words'}</span>
  );
}

/** The library on the film's settings: people, places and looks, with a rename and a removal that can be taken back. */
export function LibrarySection({ library }: { library: LibraryView }) {
  const count = library.entries.length;
  return (
    <section aria-label="Library" className="grid gap-2 border-t border-ink-800 pt-4">
      <p className={LABEL}>Library <span className="normal-case tracking-normal tabular-nums text-ink-400">{count} of {library.limit}</span></p>
      {library.loaded && count === 0 ? <p className="text-sm text-ink-400">The library is empty. Save a person, place or look from a shot.</p> : null}
      <ul className="grid gap-2">
        {library.entries.map((item) => (
          <li key={item.id} className="grid min-w-0 grid-cols-[4rem_minmax(0,1fr)] items-center gap-2 rounded-lg border border-ink-800 p-2">
            <Thumb item={item} />
            <div className="grid min-w-0 gap-1">
              <CommitText label={`Name of ${KIND_NAMES[item.kind].toLowerCase()} ${item.name}`} value={item.name} onCommit={(name) => void library.rename(item.id, name)} />
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="text-xs text-ink-400">{KIND_NAMES[item.kind]}</span>
                <button type="button" aria-label={`Remove ${item.name} from the library`} title="Remove from the library" onClick={() => library.remove(item.id)} className="inline-flex min-h-11 shrink-0 items-center rounded-lg px-3 text-sm text-ink-300 hover:text-ink-100 md:min-h-8">Remove</button>
              </div>
            </div>
          </li>
        ))}
      </ul>
      {library.pending ? (
        <p role="status" className="flex items-center gap-2 text-xs text-ink-200">
          <span className="min-w-0 flex-1">{library.pending.name} is removed from the library.</span>
          <button type="button" onClick={library.undoRemove} className="min-h-11 shrink-0 px-2 text-accent md:min-h-8">Undo</button>
        </p>
      ) : null}
      {library.notice ? <p role="status" className="text-xs text-accent-warm">{library.notice}</p> : null}
    </section>
  );
}

/** The library's entries to pick into a shot. One pick is one change in the film. */
export function LibraryPicker({ library, disabled, onPick }: { library: LibraryView; disabled: boolean; onPick: (item: LibraryItem) => void }) {
  if (library.loaded && library.entries.length === 0) return <p className="text-xs text-ink-400">The library is empty. Save a person, place or look first.</p>;
  return (
    <ul aria-label="Library entries" className="grid max-h-72 min-w-0 grid-cols-[minmax(0,1fr)] gap-1 overflow-y-auto">
      {library.entries.map((item) => (
        <li key={item.id} className="min-w-0">
          <button type="button" disabled={disabled} onClick={() => onPick(item)} className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg border border-ink-700 p-1.5 text-left text-sm text-ink-100 hover:border-ink-500 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
            <Thumb item={item} />
            <span className="min-w-0 flex-1 truncate">{item.name}</span>
            <span className="shrink-0 text-xs text-ink-400">{KIND_NAMES[item.kind]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Saves the shot's person, place or look to the library, with its picture words and its chosen picture. */
export function SaveToLibrary({ shotName, disabled, onSave }: { shotName: string; disabled: boolean; onSave: (kind: LibraryItem['kind'], name: string) => Promise<boolean> }) {
  const [kind, setKind] = useState<LibraryItem['kind']>('person');
  const [name, setName] = useState(shotName);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const kindId = useId();
  return (
    <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (!name.trim() || busy) return; setBusy(true); setSaved(null); void onSave(kind, name.trim()).then((ok) => setSaved(ok ? `Saved to the library: ${name.trim()}.` : null)).finally(() => setBusy(false)); }}>
      <label className="grid gap-1 text-xs text-ink-300"><span>Name in the library</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className="h-11 w-full min-w-0 rounded-lg border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:h-9" />
      </label>
      <fieldset className="flex flex-wrap gap-1" aria-labelledby={kindId}>
        <legend id={kindId} className="sr-only">What kind of entry</legend>
        {(Object.keys(KIND_NAMES) as LibraryItem['kind'][]).map((k) => (
          <label key={k} className={`inline-flex min-h-11 items-center rounded-md px-2.5 text-sm md:min-h-8 ${kind === k ? 'bg-accent/15 text-accent' : 'text-ink-300 hover:bg-ink-800'} focus-within:outline focus-within:outline-2 focus-within:outline-accent`}>
            <input type="radio" name="library-kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
            {KIND_NAMES[k]}
          </label>
        ))}
      </fieldset>
      <button type="submit" disabled={disabled || busy || !name.trim()} className={BUTTON}>{busy ? 'Saving to the library…' : 'Save to library'}</button>
      {saved ? <p role="status" className="text-xs text-ink-300">{saved}</p> : null}
    </form>
  );
}
