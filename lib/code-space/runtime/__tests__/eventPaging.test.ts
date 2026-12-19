import { describe, expect, it } from 'vitest';
import type { StoredAgentEvent } from '@/lib/code-space/domain';
import { MAX_EVENT_PAGE, pageEvents, parseEventPageQuery } from '../eventPaging';

// Event list paging (audit durability F11).

function events(count: number): StoredAgentEvent[] {
  return Array.from({ length: count }, (_, index) => ({ sequence: index + 1, type: 'run.created', runId: 'r', payload: {}, at: 0 }) as unknown as StoredAgentEvent);
}

describe('event list paging (F11)', () => {
  it('returns the first page with a cursor and reports more', () => {
    const page = pageEvents(events(1200), 0, 500);
    expect(page.events).toHaveLength(500);
    expect(page.events[0]?.sequence).toBe(1);
    expect(page.hasMore).toBe(true);
    expect(page.nextAfter).toBe(500);
  });

  it('continues from the cursor and ends with no next cursor', () => {
    const last = pageEvents(events(1200), 1000, 500);
    expect(last.events.map((event) => event.sequence)[0]).toBe(1001);
    expect(last.events).toHaveLength(200);
    expect(last.hasMore).toBe(false);
    expect(last.nextAfter).toBeNull();
  });

  it('caps the page size, however large the request', () => {
    expect(parseEventPageQuery(new URLSearchParams('limit=999999'))).toEqual({ after: 0, limit: MAX_EVENT_PAGE });
  });

  it('refuses a malformed cursor or limit', () => {
    expect('error' in parseEventPageQuery(new URLSearchParams('after=-1'))).toBe(true);
    expect('error' in parseEventPageQuery(new URLSearchParams('after=abc'))).toBe(true);
    expect('error' in parseEventPageQuery(new URLSearchParams('limit=0'))).toBe(true);
  });
});
