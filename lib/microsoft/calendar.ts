/**
 * Outlook calendar through Microsoft Graph (calendarView and events). calendarView returns each occurrence of a recurring event, as
 * its page says (updated 19 June 2026). Times come back in UTC and are shown in the Mac's own zone (time.ts). Titles and notes were
 * written by others: untrusted text.
 */
import { GRAPH, call, callJson, pages, type Resolved, type Session } from './client';
import { isoIn, utcInstant, utcWall } from './time';

export interface CalendarEvent { id: string; summary: string; start: string; end: string; location: string; allDay: boolean }

/** Events in a range, with their occurrences. Shown in `zone`; an all-day event shows its date only. */
export async function listEvents(r: Resolved, s: Session, from: string, to: string, zone: string): Promise<{ events: CalendarEvent[]; more: boolean }> {
  const query = new URLSearchParams({ startDateTime: new Date(from).toISOString(), endDateTime: new Date(to).toISOString(), $select: 'id,subject,start,end,location,isAllDay', $top: '50' });
  const { items, more } = await pages(r, s, `${GRAPH}/me/calendarView?${query}`, {}, 3);
  const events = items.map((e) => {
    const start = e.start as { dateTime?: string } | undefined;
    const end = e.end as { dateTime?: string } | undefined;
    const allDay = e.isAllDay === true;
    const startMs = utcInstant(start?.dateTime ?? '');
    const endMs = utcInstant(end?.dateTime ?? '');
    const location = (e.location as { displayName?: string } | undefined)?.displayName ?? '';
    return {
      id: String(e.id ?? ''),
      summary: String(e.subject ?? ''),
      start: allDay ? isoDate(startMs, zone) : isoIn(startMs, zone),
      end: allDay ? isoDate(endMs, zone) : isoIn(endMs, zone),
      location,
      allDay,
      startMs,
    } as CalendarEvent & { startMs: number };
  });
  events.sort((a, b) => a.startMs - b.startMs);
  return { events: events.map(({ startMs: _ignored, ...rest }) => rest), more };
}

/** The calendar date in `zone` for an instant, as YYYY-MM-DD. */
export function isoDate(ms: number, zone: string): string {
  return isoIn(ms, zone).slice(0, 10);
}

export async function addEvent(
  r: Resolved,
  s: Session,
  input: { title: string; start: string; end: string; location?: string; notes?: string; invitees?: string[] },
): Promise<string> {
  const guests = input.invitees ?? [];
  const body = {
    subject: input.title,
    // Written in UTC with the zone named, so no zone name needs to be guessed.
    start: { dateTime: utcWall(Date.parse(input.start)), timeZone: 'UTC' },
    end: { dateTime: utcWall(Date.parse(input.end)), timeZone: 'UTC' },
    ...(input.location ? { location: { displayName: input.location } } : {}),
    ...(input.notes ? { body: { contentType: 'Text', content: input.notes } } : {}),
    // Guests are invited by Outlook only when there are guests; the caller asks first in that case.
    ...(guests.length ? { attendees: guests.map((address) => ({ emailAddress: { address }, type: 'required' })) } : {}),
  };
  const created = await callJson(r, s, `${GRAPH}/me/events`, { method: 'POST', json: body });
  return String(created.id ?? '');
}
