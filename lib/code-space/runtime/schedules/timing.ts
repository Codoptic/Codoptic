import { z } from 'zod';

/**
 * When a scheduled run is due. Clock times are the Mac's local wall-clock time, so "daily at 09:00" stays at 09:00
 * across daylight-saving changes. "Every N minutes" counts real elapsed time from when the schedule was created.
 *
 * DST edges: a wall-clock time that does not exist (the spring-forward gap, 02:30 on Sydney's 4 Oct 2026) runs at the
 * first moment after the gap, as the JavaScript Date does. A time that happens twice (the autumn repeat) runs once,
 * at its first occurrence: the search only moves forward by calendar day, so the second copy is never picked.
 */

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
export const MIN_EVERY_MINUTES = 5;
export const MAX_EVERY_MINUTES = 7 * 24 * 60;

export const TimingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), at: z.string().regex(LOCAL_DATE_TIME, 'Give the date and time.') }).strict(),
  z.object({ kind: z.literal('every'), minutes: z.number().int().min(MIN_EVERY_MINUTES).max(MAX_EVERY_MINUTES) }).strict(),
  z.object({ kind: z.literal('daily'), time: z.string().regex(TIME_OF_DAY, 'Give the time as HH:MM.') }).strict(),
  z.object({ kind: z.literal('weekdays'), time: z.string().regex(TIME_OF_DAY, 'Give the time as HH:MM.') }).strict(),
  z.object({ kind: z.literal('weekly'), day: z.number().int().min(0).max(6), time: z.string().regex(TIME_OF_DAY, 'Give the time as HH:MM.') }).strict(),
]);

export type Timing = z.infer<typeof TimingSchema>;

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MINUTE = 60_000;

/** The local date and time a "YYYY-MM-DDTHH:MM" string names, as epoch milliseconds. */
export function localWallClockToMs(at: string): number {
  const [date, time] = at.split('T');
  const [y, mo, d] = (date ?? '').split('-').map(Number);
  const [h, mi] = (time ?? '').split(':').map(Number);
  return new Date(y ?? 0, (mo ?? 1) - 1, d ?? 1, h ?? 0, mi ?? 0, 0, 0).getTime();
}

function clockParts(time: string): { h: number; mi: number } {
  const [h, mi] = time.split(':').map(Number);
  return { h: h ?? 0, mi: mi ?? 0 };
}

/**
 * The first moment strictly after `after` that the timing is due, or null when it never is again (a one-off that has
 * passed). `anchorAt` is when the schedule was made; only "every N minutes" uses it. The first run of "every" comes one
 * interval after the anchor, not at once.
 */
export function nextOccurrence(timing: Timing, after: number, anchorAt: number = after): number | null {
  switch (timing.kind) {
    case 'once': {
      const due = localWallClockToMs(timing.at);
      return due > after ? due : null;
    }
    case 'every': {
      const step = timing.minutes * MINUTE;
      const steps = Math.max(1, Math.floor((after - anchorAt) / step) + 1);
      return anchorAt + steps * step;
    }
    case 'daily':
    case 'weekdays':
    case 'weekly': {
      const { h, mi } = clockParts(timing.time);
      const start = new Date(after);
      // Eight calendar days cover a weekly schedule whose day is today but whose time has passed.
      for (let offset = 0; offset <= 8; offset += 1) {
        const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset, h, mi, 0, 0);
        const weekday = day.getDay();
        if (timing.kind === 'weekdays' && (weekday === 0 || weekday === 6)) continue;
        if (timing.kind === 'weekly' && weekday !== timing.day) continue;
        if (day.getTime() > after) return day.getTime();
      }
      return null;
    }
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Plain words for a timing, shown on the Runs page. */
export function describeTiming(timing: Timing): string {
  switch (timing.kind) {
    case 'once': {
      const ms = localWallClockToMs(timing.at);
      const d = new Date(ms);
      return `Once, on ${d.getDate()} ${d.toLocaleString('en-AU', { month: 'short' })} ${d.getFullYear()} at ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    case 'every':
      if (timing.minutes % 60 === 0) {
        const hours = timing.minutes / 60;
        return hours === 1 ? 'Every hour' : `Every ${hours} hours`;
      }
      return `Every ${timing.minutes} minutes`;
    case 'daily':
      return `Every day at ${timing.time}`;
    case 'weekdays':
      return `Weekdays at ${timing.time}`;
    case 'weekly':
      return `Every ${DAY_NAMES[timing.day]} at ${timing.time}`;
  }
}
