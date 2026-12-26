'use client';

import { useId } from 'react';

/** An on or off setting that takes effect as a choice, with its name and what it does beside it. The whole row can be pressed. */
export function Switch({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (next: boolean) => void }) {
  const id = useId();
  return (
    <label htmlFor={id} className="ui-row flex min-h-9 cursor-pointer items-start justify-between gap-4 text-sm has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
      <span className="min-w-0">
        <span className="block font-medium text-ink-100">{label}</span>
        {hint && <span id={`${id}-hint`} className="block text-[13px] leading-5 text-ink-400">{hint}</span>}
      </span>
      <span className="relative mt-0.5 inline-flex h-6 w-10 shrink-0">
        <input id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} onChange={(event) => onChange(event.target.checked)} className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-[inherit] opacity-0" />
        <span aria-hidden className="h-full w-full rounded-full border border-ink-500 bg-ink-800 transition-colors duration-150 peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent" />
        <span aria-hidden className="absolute left-1 top-1 h-4 w-4 rounded-full bg-ink-300 transition-transform duration-150 peer-checked:translate-x-4 peer-checked:bg-on-accent" />
      </span>
    </label>
  );
}
