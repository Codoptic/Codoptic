/** The starters on a new or empty conversation. Each does one real thing; one that needs a connection says so and opens Settings. */
import type { TicSettings } from '@/lib/tic/types';

export interface Starter {
  id: string;
  /** What the button says. */
  label: string;
  /** The words put in the box, or sent at once. */
  text: string;
  /** 'fill' leaves the words in the box to edit; 'send' sends them now. */
  how: 'fill' | 'send';
  /** Something the starter needs before it can work. */
  needs?: 'calendar';
}

export const STARTERS: readonly Starter[] = [
  { id: 'reminder', label: 'Remind me to pay the power bill on Friday.', text: 'Remind me to pay the power bill on Friday.', how: 'send' },
  { id: 'plan', label: 'Plan my day', text: 'Plan my day from my calendar.', how: 'send', needs: 'calendar' },
  { id: 'lookup', label: 'Look something up', text: 'Look up ', how: 'fill' },
  { id: 'brief', label: 'Send me a morning brief', text: 'Send me a morning brief every weekday at 7:30.', how: 'send' },
];

const NEED_LINE: Record<NonNullable<Starter['needs']>, string> = {
  calendar: 'Needs a calendar. Connect one in Settings.',
};

export interface ShownStarter extends Starter {
  /** The connection it needs is not on yet. */
  missing: boolean;
  /** The plain line that says what is missing; empty when nothing is. */
  note: string;
}

/** The starters with what each one is missing, read from the Tic's settings. */
export function startersFor(settings: Pick<TicSettings, 'apple' | 'google'>): ShownStarter[] {
  const connected: Record<NonNullable<Starter['needs']>, boolean> = {
    calendar: settings.apple?.on === true || settings.google?.on === true,
  };
  return STARTERS.map((starter) => {
    const missing = starter.needs !== undefined && !connected[starter.needs];
    return { ...starter, missing, note: missing && starter.needs ? NEED_LINE[starter.needs] : '' };
  });
}
