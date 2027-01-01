import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { ACCOUNT, type MicrosoftDeps } from '../client';
import { microsoftTools } from '../../tic/connectors/microsoft';
import type { ToolContext } from '../../tic/tool';
import { STAND_IN_CLIENT_ID, fakeSecrets, microsoftStandIn, type MicrosoftStandIn } from './standIn';

const ctx: ToolContext = { ticId: 'test', via: 'mac' };
const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = vi.fn(async () => { throw new Error('a test called the global fetch'); }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function setup(extra: Partial<MicrosoftDeps> = {}) {
  const net: MicrosoftStandIn = microsoftStandIn(Date.parse('2027-01-01T00:00:00Z'));
  const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.refresh]: 'rt-0' });
  const deps: MicrosoftDeps = { fetch: net.fetch, secrets, wait: async () => undefined, maxWaitMs: 10_000, timeoutMs: 100, ...extra };
  const tools = microsoftTools(true, deps, { mail: true, calendar: true });
  return { net, tool: (name: string) => tools.find((t) => t.spec.name === name)!, };
}

describe('paging follows Graph’s own next links, and no others', () => {
  it('the calendar follows a next link on Graph, up to three pages, and says when there are more', async () => {
    const { net, tool } = setup();
    const event = (n: number) => ({ id: `e${n}`, subject: `Event ${n}`, start: { dateTime: `2027-01-0${n}T00:00:00.0000000` }, end: { dateTime: `2027-01-0${n}T01:00:00.0000000` }, isAllDay: false });
    net.routes.unshift({ match: (url) => url.includes('skiptoken=p3'), handle: () => ({ json: { value: [event(3)], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?skiptoken=p4' } }) });
    net.routes.unshift({ match: (url) => url.includes('skiptoken=p2'), handle: () => ({ json: { value: [event(2)], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?skiptoken=p3' } }) });
    net.routes.unshift({ match: (url) => url.includes('/me/calendarView') && !url.includes('skiptoken'), handle: () => ({ json: { value: [event(1)], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?skiptoken=p2' } }) });
    const out = await tool('outlook_events').run({ from: '2027-01-01T00:00:00Z', to: '2027-01-09T00:00:00Z' }, ctx);
    expect(out.text).toContain('Event 1');
    expect(out.text).toContain('Event 3');
    expect(out.text).not.toContain('Event 4');
    expect(out.text).toContain('[More events: ask for a shorter range.]');
    expect(net.seen.filter((s) => s.url.includes('/me/calendarView')).length).toBe(3);
  });
});

describe('a slow answer is stopped, and a change is never repeated', () => {
  it('a read that never answers is stopped at the time limit and says so, without a change being claimed', async () => {
    const { net, tool } = setup();
    net.faults.push({ match: (url) => url.includes('/me/messages/m1'), kind: 'hang' });
    const out = await tool('outlook_read').run({ id: 'm1' }, ctx);
    expect(out.failed).toBe(true);
    expect(out.text).toContain('could not reach Microsoft');
    expect(out.notSent).toBeUndefined();
  });

  it('an event that never answers may have been added: the person is told to look, and it is not sent again', async () => {
    const { net, tool } = setup();
    net.faults.push({ match: (url, method) => method === 'POST' && url.endsWith('/me/events'), kind: 'hang' });
    const out = await tool('outlook_add_event').run({ title: 'Lunch', start: '2027-01-02T12:00:00+11:00', end: '2027-01-02T13:00:00+11:00' }, ctx);
    expect(out.text).toMatch(/may have been done. Look in the Outlook calendar/);
    expect(net.seen.filter((s) => s.url.endsWith('/me/events')).length).toBe(1);
  });
});

describe('a large mailbox does not fill the model’s context', () => {
  it('a search returns at most ten results, and a long list is cut with the way on', async () => {
    const { net, tool } = setup();
    const long = 'Quarterly report '.repeat(60);
    net.routes.unshift({
      match: (url) => url.includes('/me/messages?'),
      handle: () => ({ json: { value: Array.from({ length: 10 }, (_, i) => ({ id: `m${i}`, subject: `${long}${i}`, from: { emailAddress: { address: 'a@example.com' } }, receivedDateTime: '2027-01-01' })) } }),
    });
    const out = await tool('outlook_search').run({ query: 'report', max: 50 }, ctx);
    expect(out.text.split('\n').length).toBeLessThanOrEqual(10);
    const asked = decodeURIComponent(net.seen.find((s) => s.url.includes('/me/messages?'))?.url ?? '');
    expect(asked).toContain('$top=10');
    expect(out.failed).toBeUndefined();
  });

  it('a very long mail is cut at the limit with the next place to read from', async () => {
    const { net, tool } = setup();
    net.routes.unshift({ match: (url) => url.includes('/me/messages/huge'), handle: () => ({ json: { subject: 'Huge', body: { contentType: 'text', content: 'x'.repeat(60_000) } } }) });
    const out = await tool('outlook_read').run({ id: 'huge' }, ctx);
    expect(out.text).toContain('[Cut:');
    expect(out.text.length).toBeLessThan(21_000);
  });
});
