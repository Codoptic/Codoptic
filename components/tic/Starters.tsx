'use client';

import type { TicSettings } from '@/lib/tic/types';
import { startersFor } from './firstRun';

export interface StartersProps {
  settings: Pick<TicSettings, 'apple' | 'google'>;
  /** Puts the words in the box, to edit before sending. */
  onFill: (text: string) => void;
  /** Sends the words now. */
  onSend: (text: string) => void;
  /** Opens Settings, for a starter that needs a connection not yet on. */
  onSettings: () => void;
}

/** Three or four quiet buttons under the greeting. No tour, no modal. */
export function Starters({ settings, onFill, onSend, onSettings }: StartersProps) {
  return (
    <div className="w-full">
      <ul aria-label="Things to try" className="mt-1 flex w-full flex-col gap-2">
        {startersFor(settings).map((starter) => (
          <li key={starter.id}>
            <button
              type="button"
              // A starter is an example: it fills the box, and the person changes the words and sends.
              title={starter.missing ? undefined : 'Puts this in the box for you to change. Nothing is sent.'}
              onClick={() => {
                if (starter.missing) onSettings();
                else if (starter.how === 'send') onSend(starter.text);
                else onFill(starter.text);
              }}
              className="ui-target flex min-h-11 w-full flex-col justify-center rounded-2xl border border-ink-700 px-4 py-2 text-left text-[15px] leading-6 text-ink-100 active:bg-ink-850"
            >
              <span>{starter.label}</span>
              {starter.note && <span className="text-[13px] leading-5 text-warn">{starter.note}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
