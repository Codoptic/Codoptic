'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Clapperboard, Plus, Send, Trash2, RotateCcw } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { FORMATS, type Format } from '@/lib/costudio/types';
import { listFilms, listTrash, restoreFilm, trashFilm, assetUrl, type FilmSummary } from '../api';
import { runTurn } from '../client/turns';
import { DEFAULT_LENGTH, LENGTH_PRESETS, formatLabel, parseSeconds } from '../model/format';

/** Starts a film in the words people use. Each one fills the sentence box and can be changed before Make film. */
const EXAMPLES = ['A product in 30 seconds, for people who work from home', 'A story about a first day at a new school', 'How to make coffee at home, in 60 seconds', 'A promise to a town, told by its baker'];

/** The start page: one sentence, a length, the shapes, and your films with their pictures. Trash can be opened and restored. */
export function StartPage() {
  const router = useRouter();
  const [idea, setIdea] = useState('');
  const [lengthChoice, setLengthChoice] = useState<number | 'other'>(DEFAULT_LENGTH);
  const [typed, setTyped] = useState('');
  const [shapes, setShapes] = useState<Format[]>(['16:9']);
  const [films, setFilms] = useState<FilmSummary[] | null>(null);
  const [trash, setTrash] = useState<FilmSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsModel, setNeedsModel] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const ideaId = useId();
  const typedId = useId();

  const seconds = lengthChoice === 'other' ? parseSeconds(typed) : ({ ok: true, seconds: lengthChoice } as const);
  const lengthError = seconds.ok ? null : seconds.detail;
  const canMake = idea.trim().length > 0 && seconds.ok && shapes.length > 0 && !busy;

  useEffect(() => {
    document.title = 'Costudio · Codoptic';
    void listFilms().then((r) => setFilms(r.films)).catch(() => setFilms([]));
  }, []);

  /** The agent makes the film from the sentence. The page opens as soon as the film exists, and its shots arrive there as they are planned. */
  const makeFilm = () => {
    if (!seconds.ok) return;
    setBusy(true);
    setError(null);
    setNeedsModel(false);
    void runTurn({ message: idea.trim(), seconds: seconds.seconds, formats: FORMATS.filter((f) => shapes.includes(f)) }, (e) => {
      if (e.type === 'film') router.push(`/costudio/${e.id}`);
      if (e.type === 'error') {
        setError(e.message);
        setNeedsModel(e.code === 'no_model');
        setBusy(false);
      }
      if (e.type === 'done') setBusy(false);
    }).finally(() => setBusy(false));
  };

  const openTrash = async () => {
    const r = await listTrash();
    setTrash(r.films);
  };

  const restore = async (id: string) => {
    await restoreFilm(id);
    setMessage('Film restored.');
    setTrash((t) => (t ?? []).filter((f) => f.id !== id));
    setFilms((await listFilms()).films);
  };

  const moveToTrash = async (f: FilmSummary) => {
    await trashFilm(f.id);
    setFilms((list) => (list ?? []).filter((x) => x.id !== f.id));
    setMessage(`${f.title} is in the trash. You can put it back from Trash.`);
  };

  const toggleShape = (f: Format) => setShapes((s) => (s.includes(f) ? s.filter((x) => x !== f) : [...s, f]));

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-4 md:gap-8 md:p-8">
      <header className="flex items-center justify-between gap-3">
        <h1 className="flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-ink-400"><Clapperboard size={16} strokeWidth={1.8} aria-hidden />Costudio</h1>
        <button type="button" onClick={() => void openTrash()} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm text-ink-300 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" title="Films you moved to the trash">
          <Trash2 size={16} strokeWidth={1.8} aria-hidden />Trash
        </button>
      </header>

      <section aria-labelledby={`${ideaId}-title`} className="grid gap-4 rounded-2xl border border-ink-700 bg-ink-900 p-5 shadow-sm md:p-6">
        <h2 id={`${ideaId}-title`} className="text-xl font-semibold text-ink-100">What is the film about?</h2>
        <label className="sr-only" htmlFor={ideaId}>The film, in one sentence</label>
        <textarea
          id={ideaId}
          value={idea}
          onChange={(e) => setIdea(e.target.value)}
          rows={3}
          maxLength={1200}
          placeholder="A bakery that opens at five, told in the baker's own words…"
          className="min-h-24 w-full resize-y break-words rounded-xl border border-ink-700 bg-ink-950 p-4 text-base leading-6 text-ink-100 placeholder:text-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        />
        <div role="group" aria-label="Example starts" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] md:flex-wrap">
          {EXAMPLES.map((text) => (
            <button key={text} type="button" onClick={() => setIdea(text)} className="min-h-11 max-w-full shrink-0 truncate rounded-full border border-ink-700 px-4 text-left text-sm text-ink-300 hover:border-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:shrink">
              {text}
            </button>
          ))}
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-xs text-ink-400">Length</legend>
            <div className="flex flex-wrap gap-2">
              {LENGTH_PRESETS.map((s) => (
                <label key={s} className={`inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-sm focus-within:outline focus-within:outline-2 focus-within:outline-accent ${lengthChoice === s ? 'border-accent bg-accent/15 text-ink-100' : 'border-ink-700 text-ink-300 hover:border-ink-500'}`}>
                  <input type="radio" name="length" value={s} checked={lengthChoice === s} onChange={() => setLengthChoice(s)} className="sr-only" />
                  {s} seconds
                </label>
              ))}
              <label className={`inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-sm focus-within:outline focus-within:outline-2 focus-within:outline-accent ${lengthChoice === 'other' ? 'border-accent bg-accent/15 text-ink-100' : 'border-ink-700 text-ink-300 hover:border-ink-500'}`}>
                <input type="radio" name="length" value="other" checked={lengthChoice === 'other'} onChange={() => setLengthChoice('other')} className="sr-only" />
                Other
              </label>
            </div>
            {lengthChoice === 'other' ? (
              <label className="grid gap-1 text-sm text-ink-300" htmlFor={typedId}>
                <span className="sr-only">Length in seconds</span>
                <input id={typedId} type="text" inputMode="numeric" aria-label="Length in seconds" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Seconds, such as 45" className="h-11 w-full rounded-lg border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:w-56" />
              </label>
            ) : null}
            {lengthError ? <p role="alert" className="text-sm text-red-300">{lengthError}</p> : null}
          </fieldset>

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-xs text-ink-400">Shape: pick one or more</legend>
            <div className="flex flex-wrap gap-2">
              {FORMATS.map((f) => (
                <label key={f} className={`inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-sm focus-within:outline focus-within:outline-2 focus-within:outline-accent ${shapes.includes(f) ? 'border-accent bg-accent/15 text-ink-100' : 'border-ink-700 text-ink-300 hover:border-ink-500'}`}>
                  <input type="checkbox" name="shape" value={f} checked={shapes.includes(f)} onChange={() => toggleShape(f)} className="sr-only" />
                  {formatLabel(f)}
                </label>
              ))}
            </div>
            {shapes.length === 0 ? <p className="text-sm text-ink-400">Choose at least one shape.</p> : null}
          </fieldset>
        </div>

        <div className="flex justify-end">
          <button type="button" onClick={() => makeFilm()} disabled={!canMake} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent px-5 text-sm font-medium text-ink-950 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
            <Send size={16} strokeWidth={1.8} aria-hidden />
            {busy ? 'Starting…' : 'Make film'}
          </button>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-red-300">
            {error}
            {needsModel ? <> <Link href="/settings#models" className="text-accent underline-offset-2 hover:underline">Open Settings</Link></> : null}
          </p>
        ) : null}
      </section>

      {message ? <p role="status" className="text-sm text-ink-300">{message}</p> : null}

      {trash !== null ? (
        <section aria-label="Trash" className="grid gap-3">
          <h2 className="text-base font-semibold text-ink-100">Trash</h2>
          {trash.length === 0 ? <p className="text-sm text-ink-400">Nothing in the trash.</p> : (
            <ul className="grid gap-2">
              {trash.map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-3 rounded-lg border border-ink-700 p-3">
                  <span className="min-w-0 truncate text-sm text-ink-200">{f.title}</span>
                  <button type="button" onClick={() => void restore(f.id)} className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-3 text-sm text-ink-300 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                    <RotateCcw size={16} strokeWidth={1.8} aria-hidden />Restore
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      <section aria-label="Your films" className="grid gap-4">
        <h2 className="text-base font-semibold text-ink-100">Your films</h2>
        {films === null ? <p role="status" className="text-sm text-ink-400">Loading your films…</p> : null}
        {films !== null && films.length === 0 ? (
          <p className="flex items-center gap-2 rounded-xl border border-dashed border-ink-700 p-6 text-sm text-ink-400"><Plus size={16} aria-hidden />Films are free on this Mac: nothing is charged to make one, and they are kept here. Write one sentence above to start.</p>
        ) : null}
        {films !== null && films.length > 0 ? (
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {films.map((f) => (
              <li key={f.id}>
                <Link href={`/costudio/${f.id}`} className="group grid overflow-hidden rounded-xl border border-ink-700 bg-ink-950 hover:border-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                  <span className="grid aspect-video place-items-center overflow-hidden bg-ink-900">
                    {f.poster ? <img src={assetUrl(f.id, f.poster)} alt="" loading="lazy" className="h-full w-full object-cover" /> : <Clapperboard size={28} strokeWidth={1.4} className="text-ink-600" aria-hidden />}
                  </span>
                  <span className="grid gap-0.5 p-3">
                    <span className="truncate text-sm font-medium text-ink-100">{f.title}</span>
                    <span className="text-xs text-ink-400">{f.shots} shots · {f.seconds} s · {f.formats.join(', ')}</span>
                  </span>
                </Link>
                <div className="mt-1 flex justify-end">
                  <button type="button" aria-label={`Move ${f.title} to trash`} title="Move to trash" onClick={() => void moveToTrash(f)} className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-xs text-ink-400 hover:bg-ink-800 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-8">
                    <Trash2 size={14} strokeWidth={1.8} aria-hidden />Trash
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </main>
  );
}
