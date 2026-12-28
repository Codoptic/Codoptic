/** Words and small helpers the Tic screens share. Plain, short words: these are read by the person. */
import type { TicColour, Via } from '@/lib/tic/types';
import type { RoutineRun } from '@/lib/tic/types';

export const COLOURS: Record<TicColour, { hex: string; word: string }> = {
  blue: { hex: '#7d95ff', word: 'Blue' },
  violet: { hex: '#b48cff', word: 'Violet' },
  teal: { hex: '#3fd0b8', word: 'Teal' },
  amber: { hex: '#e8be5a', word: 'Amber' },
  rose: { hex: '#ff7fa8', word: 'Rose' },
  green: { hex: '#6fd17a', word: 'Green' },
};

export const VIA_WORDS: Record<Via, string> = {
  phone: 'From your phone',
  mac: 'From this Mac',
  telegram: 'From Telegram',
  email: 'From email',
  routine: 'From a routine',
  checkin: 'From a check-in',
};

export const OUTCOME_WORDS: Record<RoutineRun['outcome'], string> = {
  ran: 'Ran',
  nothing: 'Nothing to report',
  held: 'Held',
  missed: 'Missed',
  failed: 'Failed',
  skipped: 'Skipped',
};

export const TASK_WORDS = { open: 'Open', needs_you: 'Needs you', done: 'Done' } as const;

export const CHECK_EVERY: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 15, label: 'Every 15 minutes' },
  { minutes: 30, label: 'Every 30 minutes' },
  { minutes: 60, label: 'Every hour' },
  { minutes: 120, label: 'Every 2 hours' },
  { minutes: 240, label: 'Every 4 hours' },
  { minutes: 480, label: 'Every 8 hours' },
];

export const EXAMPLES = [
  'Remind me to pay the power bill on Friday.',
  'What do I need to do today?',
  'Every weekday at 8, tell me what needs me.',
];

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isClock = (value: string): boolean => CLOCK.test(value);

/** Adds dictated words after what is already typed. */
export const addWords = (now: string, words: string): string => (now.trim() ? `${now.trimEnd()} ${words}` : words);

/** A time such as 9:05 am, for the person's own clock. */
export function clockOf(at: number): string {
  return new Date(at).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
}

/** Day and time: "Today 9:05 am", "Mon 9:05 am" within a week, or a date. */
export function whenOf(at: number, now: number): string {
  const day = new Date(at);
  const today = new Date(now);
  const sameDay = day.toDateString() === today.toDateString();
  if (sameDay) return `Today ${clockOf(at)}`;
  const days = Math.abs(at - now) / 86_400_000;
  if (days < 6) return `${day.toLocaleDateString('en-AU', { weekday: 'short' })} ${clockOf(at)}`;
  return `${day.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })} ${clockOf(at)}`;
}
