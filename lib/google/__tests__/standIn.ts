/**
 * A stand-in for Google, for the tests only. It answers the token endpoint, the revoke endpoint and the APIs (Gmail, Calendar, Drive,
 * Docs, Sheets, Slides) from its own state, and records every request. It never opens a connection: it is passed in as `fetch`.
 *
 * What it can do, on purpose: refuse a refresh (revoked, or a sign-in older than seven days, as Google's Testing status does), give
 * 403 or 429 on a named route, answer slowly (it waits until the caller gives up), return a large file, and answer a first call with
 * 401 so the token is refreshed. Its replies follow the field names of Google's resource shapes; they are not Google's own output.
 */
/** What Google's Slides batchUpdate refuses in the requests this app sends: a new object's id length, and text at an index past the end of a new box. */
export function slidesRefusal(raw: string): string | undefined {
  let requests: Array<Record<string, { objectId?: string; insertionIndex?: number }>> = [];
  try {
    requests = (JSON.parse(raw) as { requests?: typeof requests }).requests ?? [];
  } catch {
    return 'Invalid JSON payload received.';
  }
  const created = new Set<string>();
  for (const [index, request] of requests.entries()) {
    for (const kind of ['createSlide', 'createShape'] as const) {
      const id = request[kind]?.objectId;
      if (id === undefined) continue;
      if (id.length < 5 || id.length > 50) return `Invalid requests[${index}].${kind}: The object ID must be between 5 and 50 characters long.`;
      created.add(id);
    }
    const insert = request.insertText;
    if (insert && insert.objectId && created.has(insert.objectId) && (insert.insertionIndex ?? 0) !== 0)
      return `Invalid requests[${index}].insertText: The insertion index is past the end of the text of the shape.`;
  }
  return undefined;
}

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
  /** Each write request, as sent. */
  writes: Array<{ kind: string; url?: string; body: string }>;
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
    writes: [],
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
    // Writes (recorded in state.writes), and fixtures for the reading-order checks.
    if (u.host === 'docs.googleapis.com' && path === '/v1/documents' && method === 'POST') return json(200, { documentId: 'new-doc', title: (JSON.parse(body || '{}') as { title?: string }).title });
    if (u.host === 'docs.googleapis.com' && path === '/v1/documents/new-doc:batchUpdate' && method === 'POST') {
      state.writes.push({ kind: 'docs', body });
      const requests = (JSON.parse(body || '{}') as { requests?: Array<Record<string, unknown>> }).requests ?? [];
      return json(200, { replies: requests.filter((r) => 'replaceAllText' in r).map(() => ({ replaceAllText: { occurrencesChanged: 2 } })) });
    }
    if (u.host === 'docs.googleapis.com' && path === '/v1/documents/new-doc' && method === 'GET') return json(200, { title: 'Made', body: { content: [{ endIndex: 1 }, { endIndex: 12 }] } });
    if (u.host === 'docs.googleapis.com' && path === '/v1/documents/d2') {
      return json(200, {
        title: 'Report',
        headers: { h1: { content: [{ paragraph: { elements: [{ textRun: { content: 'Company Confidential\n' } }] } }] } },
        body: { content: [{ paragraph: { elements: [{ textRun: { content: 'Intro line\n' } }] } }] },
        tabs: [
          { tabProperties: { title: 'Summary' }, documentTab: { body: { content: [
            { paragraph: { elements: [{ textRun: { content: 'Overview\n' } }] } },
            { paragraph: { bullet: {}, elements: [{ textRun: { content: 'First point\n' } }] } },
            { table: { tableRows: [{ tableCells: [{ content: [{ paragraph: { elements: [{ textRun: { content: 'Item\n' } }] } }] }, { content: [{ paragraph: { elements: [{ textRun: { content: 'Cost\n' } }] } }] }] }, { tableCells: [{ content: [{ paragraph: { elements: [{ textRun: { content: 'Rent\n' } }] } }] }, { content: [{ paragraph: { elements: [{ textRun: { content: '1200\n' } }] } }] }] }] } },
          ] } }, childTabs: [{ tabProperties: { title: 'Detail' }, documentTab: { body: { content: [{ paragraph: { elements: [{ textRun: { content: 'Deep note\n' } }] } }] } } }] },
          { tabProperties: { title: 'Appendix' }, documentTab: { body: { content: [{ paragraph: { elements: [{ textRun: { content: 'Last tab\n' } }] } }] } } },
        ],
      });
    }
    if (u.host === 'sheets.googleapis.com' && path === '/v4/spreadsheets' && method === 'POST') return json(200, { spreadsheetId: 'new-sheet', sheets: [{ properties: { title: 'Sheet1' } }] });
    if (u.host === 'sheets.googleapis.com' && path.startsWith('/v4/spreadsheets/new-sheet/values/') && method === 'PUT') {
      state.writes.push({ kind: 'sheets', url, body });
      return json(200, { updatedCells: 4 });
    }
    if (u.host === 'sheets.googleapis.com' && path === '/v4/spreadsheets/s2') {
      return json(200, { properties: { title: 'Long' }, sheets: [{ properties: { title: 'Ledger', gridProperties: { rowCount: 20000 } } }, { properties: { title: 'Dates', gridProperties: { rowCount: 10 } } }] });
    }
    if (u.host === 'sheets.googleapis.com' && path.startsWith('/v4/spreadsheets/s2/values/')) {
      const rows = Array.from({ length: 1000 }, (_, i) => [`row ${i + 1}`, `${i + 1}`, '03/01/2027']);
      return json(200, { values: rows });
    }
    if (u.host === 'www.googleapis.com' && path === '/upload/drive/v3/files' && method === 'POST') {
      // A converted upload (A4): the file is a Google type, made by Codoptic, and the answer carries its link.
      state.writes.push({ kind: 'upload', body });
      return json(200, { id: 'uploaded-1', webViewLink: 'https://docs.google.com/document/d/uploaded-1/edit' });
    }
    if (u.host === 'slides.googleapis.com' && path === '/v1/presentations' && method === 'POST') return json(200, { presentationId: 'new-deck', title: 'Deck', slides: [{ objectId: 'default' }] });
    if (u.host === 'slides.googleapis.com' && path === '/v1/presentations/new-deck:batchUpdate') {
      // Refuses what Google refuses (C1): a new object's id must be 5 to 50 characters, and text goes into a new box at index 0 only.
      const refusal = slidesRefusal(body);
      if (refusal) return json(400, { error: { code: 400, message: refusal, status: 'INVALID_ARGUMENT' } });
      state.writes.push({ kind: 'slides', body });
      return json(200, {});
    }
    if (u.host === 'slides.googleapis.com' && path === '/v1/presentations/p2') {
      // Out of order on purpose: the box lower down is listed first; a group holds a text box and a table.
      return json(200, { title: 'Pitch 2', slides: [{ pageElements: [
        { transform: { translateX: 50, translateY: 300 }, shape: { text: { textElements: [{ textRun: { content: 'Footer words' } }] } } },
        { transform: { translateX: 50, translateY: 40 }, shape: { text: { textElements: [{ textRun: { content: 'Title words' } }] } } },
        { transform: { translateX: 50, translateY: 150 }, elementGroup: { children: [
          { transform: { translateX: 0, translateY: 0 }, shape: { text: { textElements: [{ textRun: { content: 'Grouped note' } }] } } },
          { transform: { translateX: 0, translateY: 60 }, table: { tableRows: [{ tableCells: [{ text: { textElements: [{ textRun: { content: 'A' } }] } }, { text: { textElements: [{ textRun: { content: 'B' } }] } }] }] } },
        ] } },
      ] }] });
    }
    return json(404, {});
  };

  state.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? init.body : init?.body instanceof Uint8Array ? Buffer.from(init.body).toString('latin1') : '';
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
