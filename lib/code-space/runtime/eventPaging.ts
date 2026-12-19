import type { StoredAgentEvent } from '@/lib/code-space/domain';

// Paging for a run's event list (audit durability F11). A 10,000-step run has about 4 MB of events; one response with
// all of them is what the page used to get. A page is at most MAX_EVENT_PAGE events, and the caller asks for the next
// page with the sequence of the last event it has.

export const DEFAULT_EVENT_PAGE = 500;
export const MAX_EVENT_PAGE = 2000;

export interface EventPage {
  events: StoredAgentEvent[];
  /** Sequence to pass as `after` for the next page, or null when there is nothing after this page. */
  nextAfter: number | null;
  hasMore: boolean;
}

/** Reads `after` and `limit` from a query string. Anything malformed falls back to the defaults or is refused. */
export function parseEventPageQuery(search: URLSearchParams): { after: number; limit: number } | { error: string } {
  const afterText = search.get('after');
  const limitText = search.get('limit');
  const after = afterText === null || afterText === '' ? 0 : Number(afterText);
  if (!Number.isInteger(after) || after < 0) return { error: 'after must be a whole number of zero or more' };
  const limit = limitText === null || limitText === '' ? DEFAULT_EVENT_PAGE : Number(limitText);
  if (!Number.isInteger(limit) || limit < 1) return { error: 'limit must be a whole number of one or more' };
  return { after, limit: Math.min(limit, MAX_EVENT_PAGE) };
}

/** The events with sequence after `after`, at most `limit` of them, in sequence order. */
export function pageEvents(events: StoredAgentEvent[], after: number, limit: number): EventPage {
  const remaining = events.filter((event) => event.sequence > after);
  const page = remaining.slice(0, limit);
  const hasMore = remaining.length > page.length;
  const last = page.at(-1);
  return { events: page, nextAfter: hasMore && last ? last.sequence : null, hasMore };
}
