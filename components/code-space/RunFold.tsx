'use client';

import { useState, type ReactNode } from 'react';
import { ChevronRight, type LucideIcon } from 'lucide-react';

/** One line about the run under its header that opens into the detail, so it costs a line of the screen and no more. */
export function RunFold({ icon: Icon, tone, title, note, children }: { icon: LucideIcon; tone: string; title: string; note?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label={title} className="shrink-0 border-b border-ink-700 bg-ink-900 text-[13px] leading-5 text-ink-200">
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="ui-row flex min-h-9 w-full items-center gap-2 px-3 text-left hover:bg-ink-850">
        <ChevronRight size={14} aria-hidden className={`shrink-0 text-ink-400 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
        <Icon size={16} aria-hidden className={`shrink-0 ${tone}`} />
        <span className="shrink-0 whitespace-nowrap font-medium text-ink-100">{title}</span>
        {note ? <span className="min-w-0 truncate text-ink-400">{note}</span> : null}
      </button>
      {open ? <div className="max-h-[40dvh] overflow-y-auto px-3 pb-3">{children}</div> : null}
    </section>
  );
}
