'use client';

import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

/** The one shape for loading, empty, failed and offline: an icon, a sentence that says what happened, and the next step. */
export function StatePanel({ Icon, title, tone = 'plain', action, children }: { Icon: LucideIcon; title: string; tone?: 'plain' | 'danger'; action?: ReactNode; children?: ReactNode }) {
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={`flex flex-col items-start gap-2 rounded-lg border p-4 ${tone === 'danger' ? 'border-danger/50' : 'border-ink-700'}`}>
      <p className="flex items-center gap-2 text-sm font-medium text-ink-100">
        <Icon size={16} strokeWidth={1.9} aria-hidden className={tone === 'danger' ? 'text-danger' : 'text-ink-400'} />
        {title}
      </p>
      {children && <div className="text-[13px] leading-5 text-ink-400">{children}</div>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

/** Placeholder rows while the first read is still going. Marked busy so a screen reader says so once. */
export function LoadingRows({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div aria-busy="true" aria-label={label} className="space-y-3">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="animate-pulse space-y-2 border-t border-ink-700 pt-3">
          <div className="h-3.5 w-2/5 rounded bg-ink-800" />
          <div className="h-3 w-3/5 rounded bg-ink-850" />
        </div>
      ))}
    </div>
  );
}

/** The row above a tab's list: a sentence about what the list holds, and its one main action. */
export function TabToolbar({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <p className="max-w-2xl text-[13px] leading-5 text-ink-400">{text}</p>
      {action}
    </div>
  );
}
