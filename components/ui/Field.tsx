'use client';

import type { ReactNode } from 'react';

/** The look of a text field, select or textarea. Use it with a `Field` label so the label is tied to the control. */
// 16px on a phone: iOS zooms the page when a field under 16px is focused.
export const field = 'ui-row min-h-9 w-full rounded-md border border-ink-600 bg-ink-950 px-3 text-base text-ink-100 sm:text-[13px] placeholder:text-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent aria-[invalid=true]:border-danger';

/** A label that wraps its control, so a click on the words and a screen reader both reach the control. */
export function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return <label className={`flex min-w-0 flex-col gap-1.5 text-[13px] font-medium text-ink-300 ${className}`}>{label}{children}</label>;
}
