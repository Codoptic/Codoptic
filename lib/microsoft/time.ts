/**
 * Times for the calendar. Microsoft returns event times in UTC unless asked otherwise (calendarView page, 19 June 2026), so Codoptic asks
 * for nothing and converts here, to the Mac's own zone. Dates are read with Intl, so daylight saving is right for the day it is.
 */

/** The Mac's time zone name, such as Australia/Sydney. */
export function macZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** The zone's offset from UTC in minutes at an instant. */
export function offsetMinutes(ms: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms));
  const v = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wall = Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second'));
  return Math.round((wall - Math.floor(ms / 1000) * 1000) / 60000);
}

/** An instant as an ISO 8601 text with the zone's own offset, such as 2027-01-02T09:00:00+11:00. */
export function isoIn(ms: number, zone: string): string {
  const off = offsetMinutes(ms, zone);
  const local = new Date(ms + off * 60_000).toISOString().slice(0, 19);
  const sign = off < 0 ? '-' : '+';
  const abs = Math.abs(off);
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/** Microsoft's UTC time text (seven fraction digits, no offset) as an instant. */
export function utcInstant(dateTime: string): number {
  const head = dateTime.slice(0, 19);
  return Date.parse(`${head}Z`);
}

/** An instant as Microsoft's UTC text, for a write that names the zone UTC. */
export function utcWall(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19);
}
