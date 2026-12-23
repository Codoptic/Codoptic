'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

interface CollapsibleSectionProps {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
  compact?: boolean;
  rightSlot?: ReactNode;
  className?: string;
}

export function CollapsibleSection({
  title,
  children,
  defaultOpen = true,
  compact = false,
  rightSlot,
  className = '',
}: CollapsibleSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  // Motivation vs Logic: Code Space's right sidebar is density-sensitive, so the shared header supports a compact mode
  // instead of duplicating thin-tab styling in each section that needs it.
  const headerClassName = compact
    ? 'flex w-full items-center gap-1 rounded border border-ink-700 bg-ink-900 px-1.5 py-0.5 text-left hover:bg-ink-850'
    : 'flex w-full items-center gap-1.5 rounded border border-ink-700 bg-ink-900 px-2 py-1 text-left hover:bg-ink-850';
  const titleClassName = compact
    ? 'truncate text-[13px] font-semibold uppercase tracking-[0.2em] text-ink-200'
    : 'truncate text-[13px] font-semibold uppercase tracking-wider text-ink-200';

  return (
    <section className={className}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={headerClassName}
      >
        <span className={`flex min-w-0 flex-1 items-center ${compact ? 'gap-1' : 'gap-1.5'}`}>
          {open ? (
            <ChevronDown size={compact ? 10 : 11} className="text-ink-400" />
          ) : (
            <ChevronRight size={compact ? 10 : 11} className="text-ink-400" />
          )}
          <span className={titleClassName}>{title}</span>
        </span>
        {rightSlot}
      </button>
      {open && <div className={compact ? 'mt-1.5' : 'mt-2'}>{children}</div>}
    </section>
  );
}
