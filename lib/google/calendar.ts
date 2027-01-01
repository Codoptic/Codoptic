/**
 * Google Calendar calls (Calendar API v3, events; checked 1 January 2027 at developers.google.com/workspace/calendar/api/v3/reference/events).
 * Returns data. Event titles and notes were written by others: untrusted text.
 */
import { apiJson, type Resolved, type Session } from './client';

export const CALENDAR = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

export function eventTime(value: unknown): string {
  const when = value as { dateTime?: string; date?: string } | undefined;
  return when?.dateTime ?? when?.date ?? '';
}

export interface CalendarEvent { id: string; summary: string; start: string; end: string; location: string }

export async function listEvents(r: Resolved, s: Session, from: string, to: string): Promise<CalendarEvent[]> {
  const query = new URLSearchParams({ timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '50' });
  const list = await apiJson(r, s, 'GET', `${CALENDAR}?${query}`);
  const items = Array.isArray(list.items) ? (list.items as Array<Record<string, unknown>>) : [];
  return items.map((e) => ({ id: String(e.id ?? ''), summary: String(e.summary ?? ''), start: eventTime(e.start), end: eventTime(e.end), location: String(e.location ?? '') }));
}

export async function addEvent(
  r: Resolved,
  s: Session,
  input: { title: string; start: string; end: string; location?: string; notes?: string; invitees?: string[] },
): Promise<string> {
  const guests = input.invitees ?? [];
  const body = {
    summary: input.title,
    start: { dateTime: input.start },
    end: { dateTime: input.end },
    ...(input.location ? { location: input.location } : {}),
    ...(input.notes ? { description: input.notes } : {}),
    ...(guests.length ? { attendees: guests.map((email) => ({ email })) } : {}),
  };
  // Guests are emailed by Google only when there are guests; the caller asks first in that case.
  const created = await apiJson(r, s, 'POST', `${CALENDAR}?sendUpdates=${guests.length ? 'all' : 'none'}`, body);
  return String(created.id ?? '');
}

export async function getEvent(r: Resolved, s: Session, id: string): Promise<{ summary: string; start: string }> {
  const event = await apiJson(r, s, 'GET', `${CALENDAR}/${encodeURIComponent(id)}`);
  return { summary: String(event.summary ?? 'untitled'), start: eventTime(event.start) };
}
