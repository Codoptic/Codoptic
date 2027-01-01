'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useState } from 'react';
import type { DesignSummary } from '@/lib/codesign/store';
import { sharedDesignList } from '../client/designList';
import { createBlank } from './homeClient';
import { BLANK_SIZES, DEFAULT_KIND } from './homeModel';
import { ExamplePicks } from './ExamplePicks';
import { PromptBox } from './PromptBox';
import { RecentDesigns } from './RecentDesigns';

/** The Design home, top to bottom: the box to say what to design, your recent designs, examples with pictures, and Blank. */
export function CodesignHome() {
  const router = useRouter();
  const [designs, setDesigns] = useState<DesignSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [kind, setKind] = useState(DEFAULT_KIND);
  const [blankOpen, setBlankOpen] = useState(false);
  const [blankError, setBlankError] = useState<string | null>(null);
  const blankId = useId();

  // One shared read of the list: `fresh` after a change the person made (rename, copy, trash), otherwise a recent answer is reused.
  const load = useCallback((fresh = false) => {
    return sharedDesignList({ fresh })
      .then(({ status, body }) => {
        if (status === 200 && 'designs' in body) {
          setDesigns(body.designs);
          setFailed(false);
        } else {
          setFailed(true);
        }
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const blank = async (sizeId: string) => {
    setBlankError(null);
    const made = await createBlank(sizeId);
    if (!made.ok) {
      setBlankError(made.error);
      return;
    }
    router.push(`/codesign/${made.id}`);
  };

  const pick = (text: string, chosen: string) => {
    setPrompt(text);
    setKind(chosen);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-4 md:gap-8 md:p-8">
      <header>
        <h1 className="text-sm font-medium uppercase tracking-wide text-ink-400">Codesign</h1>
      </header>

      <PromptBox
        prompt={prompt}
        onPrompt={setPrompt}
        kind={kind}
        onKind={setKind}
        systems={(designs ?? []).map((d) => ({ id: d.id, title: d.title }))}
        onStarted={(id) => router.push(`/codesign/${id}`)}
      />

      <section aria-label="Blank designs" className="grid gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            aria-expanded={blankOpen}
            aria-controls={blankId}
            onClick={() => setBlankOpen((o) => !o)}
            className="inline-flex min-h-11 items-center rounded-lg border border-ink-700 px-4 text-sm text-ink-200 hover:border-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            Blank
          </button>
          <p className="text-sm text-ink-400">An empty board of the size you pick. Nothing is sent to a model.</p>
        </div>
        <ul id={blankId} hidden={!blankOpen} className="flex flex-wrap gap-2">
          {BLANK_SIZES.map((s) => (
            <li key={s.id}>
              <button type="button" onClick={() => void blank(s.id)} className="inline-flex min-h-11 flex-col justify-center rounded-lg border border-ink-700 px-3 py-1 text-left hover:border-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                <span className="text-sm text-ink-100">{s.label}</span>
                <span className="text-xs text-ink-400">{s.w} × {s.h}</span>
              </button>
            </li>
          ))}
        </ul>
        {blankError ? <p role="alert" className="text-sm text-red-300">{blankError}</p> : null}
      </section>

      {failed ? <p role="alert" className="text-sm text-red-300">Could not load your designs. Check that Codoptic is running on this Mac.</p> : null}
      {designs === null && !failed ? <p role="status" className="text-sm text-ink-400">Loading your designs…</p> : null}
      {designs !== null ? <RecentDesigns designs={designs} onChanged={() => void load(true)} /> : null}

      <ExamplePicks onPick={pick} />

    </main>
  );
}
