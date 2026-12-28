'use client';

import { useState } from 'react';
import { formatInt, formatShort } from './grid';

/**
 * A figure in short form (1.2M), with the exact count on tap. There is no hover-only reading: a touch, a click and a keyboard all
 * reach the exact number the same way, and a second press puts the short form back.
 */
export function Amount({ value, unit, className = '' }: { value: number; unit?: string; className?: string }) {
  const [exact, setExact] = useState(false);
  const shown = exact ? formatInt(value) : formatShort(value);
  return (
    <button
      type="button"
      aria-pressed={exact}
      aria-label={`${shown}${unit ? ` ${unit}` : ''}. ${exact ? 'Show the short form' : 'Show the exact count'}`}
      onClick={() => setExact((on) => !on)}
      className={`ui-target inline-flex min-h-11 max-w-full items-center rounded-md text-left font-semibold tabular-nums text-ink-100 underline decoration-ink-600 decoration-dotted underline-offset-4 ${className}`}
    >
      {shown}
      {unit ? <span className="ml-1 font-normal text-ink-300">{unit}</span> : null}
    </button>
  );
}
