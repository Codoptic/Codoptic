/**
 * A2: a change that may have gone through (a timeout, a cut connection, a 5xx on POST, PUT or DELETE) must not say "try again".
 * The person is told to look first, and the tool result says not to repeat the call. A GET may still say "try again".
 */
import { describe, expect, it } from 'vitest';
import { api, resolve, type GoogleDeps, type Session } from '../client';

const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const CALENDAR_EVENTS = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

function deps(fetchImpl: GoogleDeps['fetch']): GoogleDeps {
  return { fetch: fetchImpl, secrets: { get: async () => 'stored', set: async () => undefined, remove: async () => undefined } as never, now: () => 1_000, timeoutMs: 50 };
}
const liveSession = (): Session => ({ token: { value: 'token-from-memory', expiresAt: 10_000_000 } });

async function messageOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected a failure');
}

describe('a change that may have gone through is not told to be tried again', () => {
  it('a send that times out says it is not known, and names where to look', async () => {
    const r = resolve(deps(() => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('aborted')), 5))));
    const message = await messageOf(api(r, liveSession(), 'POST', GMAIL_SEND, { raw: 'x' }));
    expect(message).toContain('It is not known whether Google did this');
    expect(message).toContain('Sent');
    expect(message).toContain('Do not send it again');
    expect(message).not.toContain('try again');
  });

  it('a cut connection on a calendar delete says the same, and names the calendar', async () => {
    const r = resolve(deps(async () => { throw new TypeError('socket closed'); }));
    const message = await messageOf(api(r, liveSession(), 'DELETE', `${CALENDAR_EVENTS}/evt1`));
    expect(message).toContain('It is not known whether Google did this');
    expect(message).toContain('the calendar');
    expect(message).not.toContain('try again');
  });

  it('a 500 on a change is not known either; a 500 on a read may say try again', async () => {
    const r = resolve(deps(async () => new Response('boom', { status: 500 })));
    const change = await messageOf(api(r, liveSession(), 'PUT', CALENDAR_EVENTS, {}));
    expect(change).toContain('It is not known whether Google did this');
    const read = await messageOf(api(r, liveSession(), 'GET', CALENDAR_EVENTS));
    expect(read).not.toContain('It is not known');
    expect(read).toContain('HTTP 500');
  });

  it('a read that cannot reach Google may say try again', async () => {
    const r = resolve(deps(async () => { throw new TypeError('offline'); }));
    const message = await messageOf(api(r, liveSession(), 'GET', CALENDAR_EVENTS));
    expect(message).toContain('try again');
  });
});
