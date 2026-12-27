'use client';

import type { LucideIcon } from 'lucide-react';
import { useRef, type KeyboardEvent } from 'react';

/** Pick one of a few, all in view. `as="tabs"` when each choice shows a different panel. */
export function Segmented<T extends string>({ label, value, options, onChange, as = 'radio', className = '' }: { label: string; value: T; options: ReadonlyArray<{ id: T; label: string; icon?: LucideIcon; count?: number }>; onChange: (id: T) => void; as?: 'radio' | 'tabs'; className?: string }) {
  const row = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const at = options.findIndex((option) => option.id === value);
    const next = (at + step + options.length) % options.length;
    onChange(options[next]!.id);
    row.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  };
  return (
    <div ref={row} role={as === 'tabs' ? 'tablist' : 'radiogroup'} aria-label={label} onKeyDown={move} className={`flex gap-0.5 overflow-x-auto rounded-lg bg-ink-850 p-0.5 ${className}`}>
      {options.map((option) => {
        const on = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            role={as === 'tabs' ? 'tab' : 'radio'}
            aria-selected={as === 'tabs' ? on : undefined}
            aria-checked={as === 'radio' ? on : undefined}
            title={as === 'tabs' && option.icon && !on ? option.label : undefined}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(option.id)}
            className={`ui-target flex min-h-8 shrink-0 focus-visible:!-outline-offset-2 items-center ${as === 'radio' ? 'flex-auto' : ''} justify-center gap-1.5 whitespace-nowrap rounded-md px-3 max-[359px]:px-2 text-[13px] font-medium transition-colors duration-150 ${on ? 'bg-ink-700 text-ink-100' : 'text-ink-400 hover:text-ink-100'}`}
          >
            {option.icon && <option.icon size={16} strokeWidth={1.9} aria-hidden className={on ? 'text-accent' : ''} />}
            {/* On a phone, or in a narrow panel, the tabs that are not open show their icon, so all of them fit. */}
            <span className={as === 'tabs' && option.icon && !on ? 'ui-fit-tab max-sm:sr-only' : ''}>{option.label}</span>
            {option.count !== undefined && option.count > 0 && <span className="rounded-full bg-accent/20 px-1.5 text-[13px] leading-[18px] tabular-nums text-accent">{option.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
