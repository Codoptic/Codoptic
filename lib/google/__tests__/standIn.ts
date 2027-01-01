/**
 * A stand-in for Google, for the tests only. It answers the token endpoint, the revoke endpoint and the APIs (Gmail, Calendar, Drive,
 * Docs, Sheets, Slides) from its own state, and records every request. It never opens a connection: it is passed in as `fetch`.
 *
 * What it can do, on purpose: refuse a refresh (revoked, or a sign-in older than seven days, as Google's Testing status does), give
 * 403 or 429 on a named route, answer slowly (it waits until the caller gives up), return a large file, and answer a first call with
 * 401 so the token is refreshed. Its replies follow the field names of Google's resource shapes; they are not Google's own output.
 */
export const STAND_IN_CLIENT_ID = 'standin-client-123456.apps.googleusercontent.com';
export const STAND_IN_CLIENT_SECRET = 'GOCSPX-standin-secret-987654';
export const STAND_IN_REFRESH = 'standin-refresh-token';
export const SEVEN_DAYS_MS = 7 * 86_400_000;

export interface Seen { url: string; method: string; body: string; auth?: string; at: number }

/** A fault for the next matching request (or every one, when `times` is 'always'). */
export interface Fault {
  match: (url: string, method: string) => boolean;
  kind: 'status' | 'slow' | 'unauthorized';
  status?: number;
  times?: number | 'always';
}

export interface StandIn {
  fetch: typeof fetch;
  seen: Seen[];
  faults: Fault[];
  /** The refresh token the stand-in will accept. Set to '' to refuse all. */
  refresh: string;
  /** Google ended the sign-in (as a revoke does). */
  revoked: boolean;
  /** When the current refresh token was issued; a token older than seven days is refused. */
  issuedAt: number;
  /** Count of POSTs to Gmail's send route. */
  sends: number;
  /** Large text served for every Drive text file, Doc and Slides deck. */
  bigText: string;
  setNow(at: number): void;
}

export function standIn(start = 1_800_000_000_000): StandIn {
  let clock = start;
  let tokenCount = 0;
  const state: StandIn = {
    fetch: undefined as unknown as typeof fetch,
    seen: [],
    faults: [],
    refresh: STAND_IN_REFRESH,
    revoked: false,
    issuedAt: start,
    sends: 0,
    bigText: 'word '.repeat(400_000),
    setNow(at: number) { clock = at; },
  };

  const take = (url: string, method: string): Fault | undefined => {
    const index = state.faults.findIndex((f) => f.match(url, method));
    if (index < 0) return undefined;
    const fault = state.faults[index]!;
    if (fault.times === 'always') return fault;
    const left = (fault.times ?? 1) - 1;
    if (left <= 0) state.faults.splice(index, 1);
    else fault.times = left;
    return fault;
  };

  const json = (status: number, body: unknown) => ({ status, text: async () => JSON.stringify(body) }) as unknown as Response;

  const route = (url: string, method: string, body: string, auth: string | undefined): Response => {
    const u = new URL(url);
    if (u.origin === 'https://oauth2.googleapis.com' && u.pathname === '/token') {
      const params = new URLSearchParams(body);
      if (params.get('grant_type') === 'authorization_code') {
        tokenCount += 1;
        return json(200, { access_token: `access-${tokenCount}`, expires_in: 3600, refresh_token: STAND_IN_REFRESH, scope: 'granted' });
      }
      const refreshOk = state.refresh !== '' && params.get('refresh_token') === state.refresh && !state.revoked && clock - state.issuedAt < SEVEN_DAYS_MS;
      if (!refreshOk) return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      tokenCount += 1;
      return json(200, { access_token: `access-${tokenCount}`, expires_in: 3600 });
    }
    if (u.origin === 'https://oauth2.googleapis.com' && u.pathname === '/revoke') {
      state.revoked = true;
      return json(200, {});
    }
    // Google ends the access tokens of a revoked sign-in too, so an API call with one is refused.
    if (state.revoked || !auth?.startsWith('Bearer access-')) return json(401, { error: { code: 401 } });
    const path = u.pathname;
    const q = u.searchParams;
    if (u.host === 'gmail.googleapis.com' && path === '/gmail/v1/users/me/profile') return json(200, { emailAddress: 'person@example.com' });
    if (u.host === 'gmail.googleapis.com' && path === '/gmail/v1/users/me/messages' && method === 'GET') return json(200, { messages: [{ id: 'm1' }] });
    if (u.host === 'gmail.googleapis.com' && path === '/gmail/v1/users/me/messages/m1' && method === 'GET') {
      return json(200, { snippet: 'snip', payload: { headers: [{ name: 'From', value: 'Ann <ann@example.com>' }, { name: 'Subject', value: 'Invoice' }, { name: 'Date', value: 'Mon, 1 Jan' }] } });
    }
    if (u.host === 'gmail.googleapis.com' && path === '/gmail/v1/users/me/messages/send' && method === 'POST') {
      state.sends += 1;
      return json(200, { id: 'sent-1' });
    }
    if (u.host === 'gmail.googleapis.com' && path === '/gmail/v1/users/me/drafts' && method === 'POST') return json(200, { id: 'draft-1' });
    if (u.host === 'www.googleapis.com' && path === '/calendar/v3/calendars/primary/events' && method === 'GET') {
      return json(200, { items: [{ id: 'ev1', summary: 'Dentist', start: { dateTime: '2027-01-02T09:00:00+10:00' }, end: { dateTime: '2027-01-02T10:00:00+10:00' } }] });
    }
    if (u.host === 'www.googleapis.com' && path === '/calendar/v3/calendars/primary/events' && method === 'POST') return json(200, { id: 'ev2' });
    if (u.host === 'www.googleapis.com' && path === '/calendar/v3/calendars/primary/events/ev1' && method === 'GET') return json(200, { summary: 'Dentist', start: { dateTime: '2027-01-02T09:00:00+10:00' } });
    if (u.host === 'www.googleapis.com' && path === '/calendar/v3/calendars/primary/events/ev1' && method === 'DELETE') return json(204, {});
    if (u.host === 'www.googleapis.com' && path === '/drive/v3/files' && method === 'GET') return json(200, { files: [{ id: 'f1', name: 'Plan', mimeType: 'text/plain', modifiedTime: '2027-01-01' }] });
    if (u.host === 'www.googleapis.com' && path === '/drive/v3/files/f1' && q.get('alt') === 'media') return json(200, { text: 'x' });
    if (u.host === 'www.googleapis.com' && path === '/drive/v3/files/f1' && method === 'GET') return json(200, { id: 'f1', name: 'Plan', mimeType: 'text/plain' });
    if (u.host === 'www.googleapis.com' && path === '/drive/v3/files/big' && method === 'GET') return json(200, { id: 'big', name: 'Big', mimeType: 'application/vnd.google-apps.document' });
    if (u.host === 'www.googleapis.com' && path === '/drive/v3/files/big/export') return json(200, { text: state.bigText });
    if (u.host === 'www.googleapis.com' && path === '/drive/v3/files/pic' && method === 'GET') return json(200, { id: 'pic', name: 'Photo', mimeType: 'image/png' });
    if (u.host === 'docs.googleapis.com' && path === '/v1/documents/d1') {
      return json(200, { title: 'Notes', body: { content: [{ paragraph: { elements: [{ textRun: { content: 'Hello ' } }, { textRun: { content: 'world\n' } }] } }, { table: { tableRows: [{ tableCells: [{ content: [{ paragraph: { elements: [{ textRun: { content: 'cell\n' } }] } }] }] }] } }] } });
    }
    if (u.host === 'docs.googleapis.com' && path === '/v1/documents/big') {
      return json(200, { title: 'Big doc', body: { content: [{ paragraph: { elements: [{ textRun: { content: state.bigText } }] } }] } });
    }
    if (u.host === 'sheets.googleapis.com' && path === '/v4/spreadsheets/s1') {
      return json(200, { properties: { title: 'Budget' }, sheets: [{ properties: { title: 'Jan' } }, { properties: { title: 'Feb' } }] });
    }
    if (u.host === 'sheets.googleapis.com' && path.startsWith('/v4/spreadsheets/s1/values/')) return json(200, { values: [['Item', 'Cost'], ['Rent', 1200]] });
    if (u.host === 'slides.googleapis.com' && path === '/v1/presentations/p1') {
      return json(200, { title: 'Pitch', slides: [{ pageElements: [{ shape: { text: { textElements: [{ textRun: { content: 'Opening' } }] } } }] }, { pageElements: [] }] });
    }
    return json(404, {});
  };

  state.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? init.body : '';
    state.seen.push({ url, method, body, auth: headers.authorization, at: clock });
    const signal = init?.signal ?? undefined;
    const fault = take(url, method);
    if (fault?.kind === 'slow') {
      // Answers only when the caller gives up: the abort rejects, as a real stalled connection would.
      return new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    if (fault?.kind === 'status') return json(fault.status ?? 500, { error: { code: fault.status } });
    if (fault?.kind === 'unauthorized') return json(401, {});
    return route(url, method, body, headers.authorization);
  }) as typeof fetch;
  return state;
}

/** The four accounts as today's Tic code writes them, with string values. This is the stored form a person already has. */
export const TODAYS_STORED_FORM: Record<string, string> = {
  'tic-google:client-id': STAND_IN_CLIENT_ID,
  'tic-google:client-secret': STAND_IN_CLIENT_SECRET,
  'tic-google:refresh-token': STAND_IN_REFRESH,
  'tic-google:email': 'person@example.com',
};

/** A Keychain stand-in. The tests never touch the real one. */
export function fakeSecrets(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    async get(account: string) { return data.get(account) ?? null; },
    async set(account: string, value: string) { data.set(account, value); },
    async remove(account: string) { data.delete(account); },
  };
}
