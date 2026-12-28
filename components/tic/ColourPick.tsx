'use client';

import { Check } from 'lucide-react';
import type { TicColour } from '@/lib/tic/types';
import { COLOURS } from './labels';

/** The colour that marks a Tic. Each choice is named, so the colour is never the only sign of which is picked. */
export function ColourPick({ value, onChange }: { value: TicColour; onChange: (colour: TicColour) => void }) {
  return (
    <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-2">
      {(Object.keys(COLOURS) as TicColour[]).map((colour) => {
        const on = colour === value;
        return (
          <button
            key={colour}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={COLOURS[colour].word}
            onClick={() => onChange(colour)}
            className={`ui-target inline-flex min-h-11 items-center gap-2 rounded-full border px-3 text-[15px] ${on ? 'border-accent bg-accent/15 text-ink-100' : 'border-ink-600 text-ink-300'}`}
          >
            <span aria-hidden className="inline-flex h-5 w-5 items-center justify-center rounded-full" style={{ background: COLOURS[colour].hex }}>{on && <Check size={12} strokeWidth={3} className="text-on-accent" />}</span>
            {COLOURS[colour].word}
          </button>
        );
      })}
    </div>
  );
}
