'use client';

import { PenTool, Plus } from 'lucide-react';

/**
 * The Design list at /codesign. Designs come from the store that part A provides; until it is merged the list is empty and
 * the New button says why it cannot yet make one.
 */
export function CodesignHome() {
  return (
    <main className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-6">
      <header className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-semibold text-ink-100">Design</h1>
        <button type="button" disabled title="Designs are stored once the Codesign core is merged" className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-3 text-sm font-medium text-ink-950 disabled:opacity-40">
          <Plus size={16} strokeWidth={1.8} aria-hidden />
          New design
        </button>
      </header>
      <section aria-label="Your designs" className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-ink-700 p-10 text-center">
        <PenTool size={28} strokeWidth={1.6} aria-hidden className="text-ink-400" />
        <p className="text-base font-medium text-ink-100">No designs yet</p>
        <p className="max-w-sm text-sm leading-6 text-ink-400">Boards, slides and documents you make here are kept on this Mac, in the design's own folder.</p>
      </section>
    </main>
  );
}
