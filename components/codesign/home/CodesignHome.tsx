'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { DesignSummary } from '@/lib/codesign/store';
import { listDesigns } from '../client/api';
import { createBlank } from './homeClient';
import { BLANK_SIZES } from './homeModel';
import { PromptBox } from './PromptBox';
import { RecentDesigns } from './RecentDesigns';

/** The Design home: one box to say what to design, blank sizes, and your recent designs with pictures. */
export function CodesignHome() {
  const router = useRouter();
  const [designs, setDesigns] = useState<DesignSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [blankError, setBlankError] = useState<string | null>(null);

  const load = useCallback(() => {
    return listDesigns()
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

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-8 overflow-auto p-4 md:p-8">
      <header>
        <h1 className="text-sm font-medium uppercase tracking-wide text-ink-400">Design</h1>
      </header>

      <PromptBox systems={(designs ?? []).map((d) => ({ id: d.id, title: d.title }))} onStarted={(id) => router.push(`/codesign/${id}`)} />

      <section aria-labelledby="blank-heading" className="grid gap-3">
        <h2 id="blank-heading" className="text-base font-semibold text-ink-100">Or start blank</h2>
        <ul className="flex flex-wrap gap-2">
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
      {designs !== null ? <RecentDesigns designs={designs} onChanged={() => void load()} /> : null}
    </main>
  );
}
