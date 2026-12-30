'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PenTool, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DesignSummary } from '@/lib/codesign/store';
import { createDesign, listDesigns } from '../client/api';

const KINDS: Array<{ id: string; label: string; hint: string }> = [
  { id: 'screen', label: 'App or web screen', hint: 'Phone, tablet or desktop screens, with fluid boards' },
  { id: 'slide', label: 'Slides', hint: 'A deck, presented from the slide strip' },
  { id: 'document', label: 'Document', hint: 'Pages of text and pictures' },
  { id: 'poster', label: 'Poster', hint: 'One large board for print or a screen' },
  { id: 'social', label: 'Social picture', hint: 'A square or story-sized picture' },
  { id: 'free', label: 'Free canvas', hint: 'Boards and notes with no set size' },
];

/** The Design list at /codesign: your designs with a summary, and New with a kind and an optional title. */
export function CodesignHome() {
  const router = useRouter();
  const [designs, setDesigns] = useState<DesignSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [making, setMaking] = useState(false);
  const [kind, setKind] = useState('screen');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listDesigns()
      .then(({ status, body }) => (status === 200 && 'designs' in body ? setDesigns(body.designs) : setFailed(true)))
      .catch(() => setFailed(true));
  }, []);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { status, body } = await createDesign({ kind, title: title.trim() || undefined });
      if (status !== 201 || !('design' in body)) throw new Error('refused');
      router.push(`/codesign/${body.design.id}`);
    } catch {
      setError('Could not make the design. Check that Codoptic is running on this Mac, then try again.');
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-6">
      <header className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-semibold text-ink-100">Design</h1>
        <button type="button" onClick={() => setMaking((m) => !m)} aria-expanded={making} className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-3 text-sm font-medium text-ink-950">
          <Plus size={16} strokeWidth={1.8} aria-hidden />
          New design
        </button>
      </header>
      {making ? (
        <section aria-label="New design" className="grid gap-4 rounded-xl border border-ink-700 bg-ink-900 p-4">
          <fieldset className="grid gap-2 sm:grid-cols-3">
            <legend className="mb-2 text-sm text-ink-300">What is it?</legend>
            {KINDS.map((k) => (
              <label key={k.id} className={`cursor-pointer rounded-lg border p-3 text-sm ${kind === k.id ? 'border-accent bg-accent/10 text-ink-100' : 'border-ink-700 text-ink-300 hover:border-ink-500'}`}>
                <input type="radio" name="kind" value={k.id} checked={kind === k.id} onChange={() => setKind(k.id)} className="sr-only" />
                <span className="block font-medium">{k.label}</span>
                <span className="block text-xs text-ink-400">{k.hint}</span>
              </label>
            ))}
          </fieldset>
          <label className="grid gap-1 text-sm text-ink-300">
            Name (optional)
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} className="h-9 rounded-md border border-ink-700 bg-ink-950 px-3 text-ink-100" />
          </label>
          {error ? <p role="alert" className="text-sm text-red-300">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setMaking(false)} className="h-9 rounded-md px-3 text-sm text-ink-300 hover:bg-ink-800">Cancel</button>
            <button type="button" onClick={create} disabled={busy} className="h-9 rounded-md bg-accent px-3 text-sm font-medium text-ink-950 disabled:opacity-50">Create</button>
          </div>
        </section>
      ) : null}
      <section aria-label="Your designs" className="flex flex-1 flex-col gap-3">
        {failed ? <p role="alert" className="text-sm text-red-300">Could not load your designs. Check that Codoptic is running on this Mac.</p> : null}
        {designs && designs.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-ink-700 p-10 text-center">
            <PenTool size={28} strokeWidth={1.6} aria-hidden className="text-ink-400" />
            <p className="text-base font-medium text-ink-100">No designs yet</p>
            <p className="max-w-sm text-sm leading-6 text-ink-400">Boards, slides and documents you make here are kept on this Mac, in the design’s own folder.</p>
          </div>
        ) : null}
        {designs && designs.length > 0 ? (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {designs.map((d) => (
              <li key={d.id}>
                <Link href={`/codesign/${d.id}`} className="block rounded-xl border border-ink-700 p-4 hover:border-ink-500">
                  <span className="block truncate text-sm font-medium text-ink-100">{d.title}</span>
                  <span className="mt-1 block text-xs text-ink-400">{d.boards} {d.boards === 1 ? 'board' : 'boards'} · edited {new Date(d.updatedAt).toLocaleDateString('en-AU')}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </main>
  );
}
