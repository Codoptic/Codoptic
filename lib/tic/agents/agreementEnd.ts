/**
 * The one end date of an email agreement. The end is stored as an instant: midnight that starts the day after the last
 * day, in the person's time zone. The check at sending time refuses from that instant, so the last day is whole. The card
 * and the saved agreement name the same day, read back from that instant. Days are calendar days, so a daylight saving
 * change does not move the end by an hour.
 */

/** The longest agreement the engine accepts, in days. */
export const MAX_AGREEMENT_DAYS = 365;
/** Used when no period is given: 30 days on. */
export const DEFAULT_AGREEMENT_DAYS = 30;

const DAY = 86_400_000;
const KEY = /^\d{4}-\d{2}-\d{2}$/;

/** The person’s own time zone, as this Mac has it. */
export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const keyFormat = (zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
const partsFormat = (zone: string) => new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

/** The calendar day of an instant in a zone, as YYYY-MM-DD. */
export function dayKeyIn(ms: number, zone: string): string {
  return keyFormat(zone).format(new Date(ms));
}

/** A calendar day moved by whole days. Pure calendar arithmetic, so no zone or saving change touches it. */
export function addDays(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** How far a zone's clock is ahead of UTC at an instant, in milliseconds. */
function zoneOffset(ms: number, zone: string): number {
  const parts = Object.fromEntries(partsFormat(zone).formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return local - (ms - (((ms % 1000) + 1000) % 1000));
}

/** Midnight at the start of a calendar day in a zone, as an instant. Two passes settle a saving change at midnight. */
export function startOfDayIn(key: string, zone: string): number {
  const [year, month, day] = key.split('-').map(Number);
  const guess = Date.UTC(year!, month! - 1, day!);
  const first = guess - zoneOffset(guess, zone);
  return guess - zoneOffset(first, zone);
}

/** The last day in words, as the person reads it: "30 January 2027". */
export function labelOfKey(key: string): string {
  return new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(Date.parse(`${key}T00:00:00Z`)));
}

/** The last day an agreement is in force, read back from its stored end. */
export function lastDayOfEnd(endsAt: number, zone: string): string {
  return dayKeyIn(endsAt - 1, zone);
}

/** The one date a yes card, the saved agreement and the success words all show. */
export function labelOfEnd(endsAt: number, zone: string): string {
  return labelOfKey(lastDayOfEnd(endsAt, zone));
}

/** The end for an agreement that lasts `days` calendar days from `now`, counting the day it starts as today. */
export function agreementEnd(now: number, days: number, zone: string): { endsAt: number; lastDay: string; label: string } {
  const lastDay = addDays(dayKeyIn(now, zone), days);
  return { endsAt: startOfDayIn(addDays(lastDay, 1), zone), lastDay, label: labelOfKey(lastDay) };
}

/**
 * The end the person asked for: a last day written as YYYY-MM-DD, or a number of days. Refused when the last day is in the
 * past or beyond the longest agreement. A period is clamped to what the engine accepts.
 */
export function resolveAgreementEnd(input: { until?: unknown; days?: unknown }, now: number, zone: string): { ok: true; endsAt: number; label: string } | { ok: false; why: string } {
  const today = dayKeyIn(now, zone);
  const longest = addDays(today, MAX_AGREEMENT_DAYS);
  if (typeof input.until === 'string' && input.until.trim() !== '') {
    const lastDay = input.until.trim();
    if (!KEY.test(lastDay) || Number.isNaN(Date.parse(`${lastDay}T00:00:00Z`))) return { ok: false, why: 'Give the last day as a date, such as 2027-01-30.' };
    if (lastDay < today) return { ok: false, why: 'The last day must be today or later.' };
    if (lastDay > longest) return { ok: false, why: `The longest agreement is ${MAX_AGREEMENT_DAYS} days.` };
    const endsAt = startOfDayIn(addDays(lastDay, 1), zone);
    return { ok: true, endsAt, label: labelOfKey(lastDay) };
  }
  const requested = typeof input.days === 'number' && Number.isFinite(input.days) ? Math.round(input.days) : DEFAULT_AGREEMENT_DAYS;
  const end = agreementEnd(now, Math.min(Math.max(requested, 1), MAX_AGREEMENT_DAYS), zone);
  return { ok: true, endsAt: end.endsAt, label: end.label };
}
