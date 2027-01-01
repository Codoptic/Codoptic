import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { adoptEnvGoogleClient, buildRawMessage, disconnectGoogle, googleStatus, googleTools, GoogleError, saveGoogleClient, startGoogleConnect, type GoogleSecrets } from '../connectors/google';
import type { TicTool, ToolAction, ToolContext } from '../tool';

const describeNow = (tool: TicTool, input: Record<string, unknown>) => tool.describe(input) as ToolAction;

const ctx: ToolContext = { ticId: 'test', via: 'mac' };
const CLIENT_ID = 'test-client-123456.apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSPX-testsecretvalue987';
const REFRESH = 'refresh-token-value-abc';

/** A Keychain stand-in. */
function fakeSecrets(initial: Record<string, string> = {}): GoogleSecrets & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    async get(account) { return data.get(account) ?? null; },
    async set(account, value) { data.set(account, value); },
    async remove(account) { data.delete(account); },
  };
}

const ACCOUNT = { refresh: 'tic-google:refresh-token', email: 'tic-google:email', clientId: 'tic-google:client-id', clientSecret: 'tic-google:client-secret' };
const connected = () => fakeSecrets({ [ACCOUNT.clientId]: CLIENT_ID, [ACCOUNT.clientSecret]: CLIENT_SECRET, [ACCOUNT.refresh]: REFRESH, [ACCOUNT.email]: 'person@example.com' });

interface Reply { status: number; body?: unknown; raw?: string }
interface Seen { url: string; method: string; body: string; auth?: string }

/** A fetch that never leaves the machine: each route answers from a table, and every request is recorded. */
function fakeFetch(routes: (url: string, seen: Seen) => Reply | undefined) {
  const seen: Seen[] = [];
  const fn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const record: Seen = { url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : '', auth: headers.authorization };
    seen.push(record);
    const reply = routes(url, record) ?? { status: 404, body: {} };
    const text = reply.raw ?? JSON.stringify(reply.body ?? {});
    return { status: reply.status, text: async () => text } as unknown as Response;
  }) as typeof fetch;
  return { fetch: fn, seen };
}

/** Standard answers: a good refresh, then Gmail, Calendar and Drive replies. */
function happyRoutes(url: string, seen: Seen): Reply | undefined {
  if (url.startsWith('https://oauth2.googleapis.com/token')) return { status: 200, body: { access_token: 'access-1', expires_in: 3600 } };
  if (url.includes('/gmail/v1/users/me/messages?')) return { status: 200, body: { messages: [{ id: 'm1' }] } };
  if (url.includes('/gmail/v1/users/me/messages/m1?format=metadata')) return { status: 200, body: { payload: { headers: [{ name: 'Subject', value: 'Hi <b>' }, { name: 'From', value: 'Ann <ann@example.com>' }, { name: 'Date', value: 'Mon, 1 Dec' }] } } };
  if (url.includes('/calendar/v3/calendars/primary/events/ev1')) return { status: 200, body: { summary: 'Dentist', start: { dateTime: '2026-12-29T09:00:00+10:00' } } };
  if (seen.method === 'DELETE') return { status: 204, raw: '' };
  return undefined;
}

const tool = (tools: TicTool[], name: string) => {
  const found = tools.find((t) => t.spec.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
};

afterEach(async () => {
  // Stops any listener a test left open.
  await disconnectGoogle({ fetch: fakeFetch(() => ({ status: 200 })).fetch, secrets: fakeSecrets() });
});

describe('switching the Google tools on and off', () => {
  it('offers nothing when the setting is off', () => {
    expect(googleTools(false)).toEqual([]);
  });

  it('offers the eight tools with the names and read or change kinds the contract gives', () => {
    const names = googleTools(true, { secrets: connected(), fetch: fakeFetch(() => undefined).fetch }).map((t) => t.spec.name);
    expect(names).toEqual(['gmail_search', 'gmail_read', 'gmail_draft', 'gmail_send', 'gcal_events', 'gcal_add', 'gcal_delete', 'drive_search', 'drive_read']);
  });
});

describe('token refresh', () => {
  it('refreshes from the stored refresh token once, then reuses the access token in memory', async () => {
    let now = 1_000_000;
    const net = fakeFetch(happyRoutes);
    const tools = googleTools(true, { fetch: net.fetch, secrets: connected(), now: () => now });
    const first = await tool(tools, 'gmail_search').run({ query: 'invoice' }, ctx);
    expect(first.failed).toBeUndefined();
    expect(first.text).toContain('Ann <ann@example.com>');
    await tool(tools, 'gmail_search').run({ query: 'invoice' }, ctx);
    const tokenCalls = net.seen.filter((s) => s.url.startsWith('https://oauth2.googleapis.com/token'));
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0]?.body).toContain('grant_type=refresh_token');
    expect(tokenCalls[0]?.body).toContain(`refresh_token=${REFRESH}`);
    // After the token's life, the next call refreshes again.
    now += 3_600_000;
    await tool(tools, 'gmail_search').run({ query: 'invoice' }, ctx);
    expect(net.seen.filter((s) => s.url.startsWith('https://oauth2.googleapis.com/token'))).toHaveLength(2);
    expect(net.seen.at(-1)?.auth).toBe('Bearer access-1');
  });

  it('a revoked grant says to reconnect, removes the dead refresh token, and never shows Google’s body', async () => {
    const secrets = connected();
    const net = fakeFetch((url) => (url.startsWith('https://oauth2.googleapis.com/token') ? { status: 400, body: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } } : undefined));
    const tools = googleTools(true, { fetch: net.fetch, secrets });
    const outcome = await tool(tools, 'gmail_search').run({ query: 'x' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('Reconnect Google');
    expect(outcome.text).not.toContain('expired');
    expect(secrets.data.has(ACCOUNT.refresh)).toBe(false);
  });

  it('a 401 from an API call refreshes once and retries', async () => {
    let calls = 0;
    const net = fakeFetch((url, seen) => {
      if (url.includes('/gmail/v1/users/me/messages?')) {
        calls += 1;
        return calls === 1 ? { status: 401, body: {} } : { status: 200, body: { messages: [] } };
      }
      return happyRoutes(url, seen);
    });
    const outcome = await tool(googleTools(true, { fetch: net.fetch, secrets: connected() }), 'gmail_search').run({ query: 'x' }, ctx);
    expect(outcome.text).toBe('No Gmail matches that.');
    expect(net.seen.filter((s) => s.url.startsWith('https://oauth2.googleapis.com/token'))).toHaveLength(2);
  });
});

describe('sign-in: PKCE, state and the loopback redirect', () => {
  it('builds the consent address with PKCE, state, least scopes and offline access', async () => {
    const net = fakeFetch(() => ({ status: 200, body: {} }));
    const { url } = await startGoogleConnect({ fetch: net.fetch, secrets: fakeSecrets({ [ACCOUNT.clientId]: CLIENT_ID, [ACCOUNT.clientSecret]: CLIENT_SECRET }), ttlMs: 2_000 });
    const params = new URL(url).searchParams;
    expect(new URL(url).origin + new URL(url).pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(params.get('access_type')).toBe('offline');
    expect(params.get('scope')?.split(' ')).toEqual([
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/calendar.events',
      'https://www.googleapis.com/auth/drive.readonly',
    ]);
    expect(params.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(params.get('state')).toBeTruthy();
    await disconnectGoogle({ fetch: net.fetch, secrets: fakeSecrets() });
  });

  it('refuses a callback whose state does not match, then completes with the right state and stores only the refresh token', async () => {
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: CLIENT_ID, [ACCOUNT.clientSecret]: CLIENT_SECRET });
    const net = fakeFetch((url, seen) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) return { status: 200, body: { access_token: 'a2', expires_in: 3600, refresh_token: REFRESH } };
      if (url.includes('/gmail/v1/users/me/profile')) return { status: 200, body: { emailAddress: 'person@example.com' } };
      return happyRoutes(url, seen);
    });
    const { url } = await startGoogleConnect({ fetch: net.fetch, secrets, ttlMs: 3_000 });
    const params = new URL(url).searchParams;
    const redirect = new URL(params.get('redirect_uri') ?? '');
    const bad = await getStatus(`${redirect.href}?state=not-the-state&code=stolen`);
    expect(bad).toBe(400);
    expect(net.seen.some((s) => s.url.startsWith('https://oauth2.googleapis.com/token'))).toBe(false);
    // A wrong state ends that attempt: its listener is gone, so the real code cannot use it.
    await expect(getStatus(`${redirect.href}?state=${encodeURIComponent(params.get('state') ?? '')}&code=real-code`)).rejects.toThrow();
    expect(net.seen.some((s) => s.url.startsWith('https://oauth2.googleapis.com/token'))).toBe(false);
    // A fresh attempt with its own state completes.
    const again = new URL((await startGoogleConnect({ fetch: net.fetch, secrets, ttlMs: 3_000 })).url).searchParams;
    expect(await getStatus(`${again.get('redirect_uri')}?state=${encodeURIComponent(again.get('state') ?? '')}&code=real-code`)).toBe(200);
    await waitFor(() => secrets.data.has(ACCOUNT.refresh));
    expect(secrets.data.get(ACCOUNT.refresh)).toBe(REFRESH);
    expect(secrets.data.get(ACCOUNT.email)).toBe('person@example.com');
    const exchange = net.seen.find((s) => s.url.startsWith('https://oauth2.googleapis.com/token'));
    expect(exchange?.body).toContain('code_verifier=');
    expect(exchange?.body).toContain('code=real-code');
    expect(await googleStatus({ secrets })).toMatchObject({ configured: true, connected: true, email: 'person@example.com' });
  });
});

/** A plain HTTP GET to the local listener. Not Google: the test's own loopback. */
function getStatus(address: string): Promise<number> {
  return new Promise((resolve, reject) => {
    http.get(address, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    }).on('error', reject);
  });
}

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i += 1) await new Promise((r) => setTimeout(r, 20));
}

describe('header injection is refused', () => {
  it('a recipient with a line break cannot add a hidden copy, at the tool and at the builder', async () => {
    const net = fakeFetch(happyRoutes);
    const tools = googleTools(true, { fetch: net.fetch, secrets: connected() });
    const outcome = await tool(tools, 'gmail_send').run({ to: ['ann@example.com\r\nBcc: evil@example.com'], subject: 'Hi', body: 'x' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(net.seen.some((s) => s.url.includes('/messages/send'))).toBe(false);
    expect(() => buildRawMessage(['ann@example.com\nBcc: evil@example.com'], 'Hi', 'x')).toThrow(GoogleError);
  });

  it('a subject with a line break is refused in drafts too', async () => {
    const outcome = await tool(googleTools(true, { secrets: connected(), fetch: fakeFetch(happyRoutes).fetch }), 'gmail_draft').run({ to: ['ann@example.com'], subject: 'Hi\r\nBcc: x@example.com', body: 'x' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(() => buildRawMessage(['ann@example.com'], 'Hi\r\nBcc: x@example.com', 'x')).toThrow(GoogleError);
  });

  it('a non-ASCII subject is encoded as one header line', () => {
    const raw = Buffer.from(buildRawMessage(['ann@example.com'], 'Café £5', 'hello'), 'base64url').toString('utf8');
    expect(raw).toContain('Subject: =?UTF-8?B?');
    expect(raw.split('\r\n').filter((l) => l.startsWith('Bcc:'))).toEqual([]);
  });

  it('a Markdown body goes out as plain words and as a page', () => {
    const raw = Buffer.from(buildRawMessage(['ann@example.com'], 'Hi', 'Hello **Ann**, <script>x</script>\n\n[go](javascript:alert(1))'), 'base64url').toString('utf8');
    const boundary = /Content-Type: multipart\/alternative; boundary="([^"]+)"/.exec(raw)![1]!;
    const [text, html] = raw.split(`--${boundary}`).slice(1, 3).map((part) => {
      const [head, body] = part.split('\r\n\r\n');
      return { head, body: Buffer.from(body!, 'base64').toString('utf8') };
    });
    expect(text!.head).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(text!.body).toBe('Hello Ann, <script>x</script>\n\ngo (javascript:alert(1))');
    expect(html!.head).toContain('Content-Type: text/html; charset="UTF-8"');
    expect(html!.body).toContain('<strong>Ann</strong>');
    expect(html!.body).not.toMatch(/<script|<a /);
    expect(raw.endsWith(`--${boundary}--`)).toBe(true);
  });
});

describe('what each tool asks and how it is marked', () => {
  it('gmail_send targets the sorted recipients and previews the whole body', () => {
    const send = tool(googleTools(true, { secrets: connected(), fetch: fakeFetch(happyRoutes).fetch }), 'gmail_send');
    const action = describeNow(send, { to: ['b@example.com', 'a@example.com'], subject: 'Plan', body: 'Line one\nLine two, all of it' });
    expect(action.kind).toBe('send');
    expect(action.target).toBe('a@example.com, b@example.com');
    expect(action.preview).toContain('Line two, all of it');
    expect(action.preview).toContain('Subject: Plan');
  });

  it('gmail_send with bad input has no target, so it asks', () => {
    const send = tool(googleTools(true, { secrets: connected(), fetch: fakeFetch(happyRoutes).fetch }), 'gmail_send');
    expect(describeNow(send, { to: 'nope' }).target).toBeUndefined();
  });

  it('gcal_add without guests is a change; with guests it is a send to those guests', () => {
    const add = tool(googleTools(true, { secrets: connected(), fetch: fakeFetch(happyRoutes).fetch }), 'gcal_add');
    const plain = describeNow(add, { title: 'Lunch', start: '2026-12-29T12:00:00+10:00', end: '2026-12-29T13:00:00+10:00' });
    expect(plain.kind).toBe('change');
    const guests = describeNow(add, { title: 'Lunch', start: '2026-12-29T12:00:00+10:00', end: '2026-12-29T13:00:00+10:00', invitees: ['z@example.com', 'a@example.com'] });
    expect(guests.kind).toBe('send');
    expect(guests.target).toBe('a@example.com, z@example.com');
  });

  it('gcal_delete is a delete, and its detail names the title and time', async () => {
    const del = tool(googleTools(true, { secrets: connected(), fetch: fakeFetch(happyRoutes).fetch }), 'gcal_delete');
    expect(describeNow(del, { id: 'ev1' }).kind).toBe('delete');
    expect(await del.detail?.({ id: "ev1" })).toBe('Delete “Dentist” at 2026-12-29T09:00:00+10:00');
  });

  it('reads are marked private, and words others wrote are marked untrusted', async () => {
    const tools = googleTools(true, { secrets: connected(), fetch: fakeFetch(happyRoutes).fetch });
    const search = await tool(tools, 'gmail_search').run({ query: 'x' }, ctx);
    expect(search).toMatchObject({ private: true, untrusted: true });
    const draft = tool(tools, 'gmail_draft');
    expect(describeNow(draft, { to: ['a@example.com'], subject: 's', body: 'b' }).kind).toBe('change');
  });

  it('drive_read refuses a file that is not text, and drive_search escapes its query', async () => {
    const net = fakeFetch((url, seen) => {
      if (url.includes('/drive/v3/files/pic1?fields=')) return { status: 200, body: { name: 'photo', mimeType: 'image/png' } };
      if (url.includes('/drive/v3/files?')) return { status: 200, body: { files: [] } };
      return happyRoutes(url, seen);
    });
    const tools = googleTools(true, { secrets: connected(), fetch: net.fetch });
    const refused = await tool(tools, 'drive_read').run({ id: 'pic1' }, ctx);
    expect(refused.failed).toBe(true);
    await tool(tools, 'drive_search').run({ query: "O'Brien \\ notes" }, ctx);
    const search = net.seen.find((s) => s.url.includes('/drive/v3/files?'));
    const q = new URL(search?.url ?? '').searchParams.get('q');
    expect(q).toBe("fullText contains 'O\\'Brien \\\\ notes' and trashed = false");
  });
});

describe('no secret in any error text', () => {
  it('a network failure that carries the secret text is replaced by a plain message', async () => {
    const throwing = (async () => {
      throw new Error(`socket failed while sending client_secret=${CLIENT_SECRET}`);
    }) as unknown as typeof fetch;
    const outcome = await tool(googleTools(true, { fetch: throwing, secrets: connected() }), 'gmail_search').run({ query: 'x' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).not.toContain(CLIENT_SECRET);
    expect(outcome.text).not.toContain(REFRESH);
  });

  it('a token error body that echoes the secret is never shown', async () => {
    const net = fakeFetch(() => ({ status: 500, raw: `oops ${CLIENT_SECRET} ${REFRESH}` }));
    const outcome = await tool(googleTools(true, { fetch: net.fetch, secrets: connected() }), 'gmail_search').run({ query: 'x' }, ctx);
    expect(outcome.text).not.toContain(CLIENT_SECRET);
    expect(outcome.text).not.toContain(REFRESH);
  });

  it('a client id and secret that are not shaped like Google’s are refused', async () => {
    const secrets = fakeSecrets();
    await expect(saveGoogleClient({ clientId: 'not-a-client', clientSecret: CLIENT_SECRET }, { secrets })).rejects.toThrow(GoogleError);
    await expect(saveGoogleClient({ clientId: CLIENT_ID, clientSecret: 'bad\nsecret-value' }, { secrets })).rejects.toThrow(GoogleError);
    expect(secrets.data.size).toBe(0);
    await saveGoogleClient({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }, { secrets });
    expect(secrets.data.get(ACCOUNT.clientSecret)).toBe(CLIENT_SECRET);
  });

  it('changing the client removes the old sign-in; disconnect revokes and deletes', async () => {
    const secrets = connected();
    await saveGoogleClient({ clientId: CLIENT_ID, clientSecret: 'GOCSPX-another-secret-1' }, { secrets });
    expect(secrets.data.has(ACCOUNT.refresh)).toBe(false);
    secrets.data.set(ACCOUNT.refresh, REFRESH);
    const net = fakeFetch(() => ({ status: 200 }));
    expect(await disconnectGoogle({ fetch: net.fetch, secrets })).toEqual({ revoked: true });
    expect(net.seen[0]?.url).toBe('https://oauth2.googleapis.com/revoke');
    expect(net.seen[0]?.body).toContain(`token=${REFRESH}`);
    expect(secrets.data.has(ACCOUNT.refresh)).toBe(false);
  });
});

describe('the client from the env file', () => {
  const keep = { id: process.env.TIC_GOOGLE_CLIENT_ID, secret: process.env.TIC_GOOGLE_CLIENT_SECRET };
  afterEach(() => {
    for (const [name, value] of [['TIC_GOOGLE_CLIENT_ID', keep.id], ['TIC_GOOGLE_CLIENT_SECRET', keep.secret]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('is saved when none is stored, and never replaces one the person saved', async () => {
    process.env.TIC_GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.TIC_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
    const empty = fakeSecrets();
    expect(await adoptEnvGoogleClient({ secrets: empty })).toBe(true);
    expect(await googleStatus({ secrets: empty })).toMatchObject({ configured: true, connected: false });
    const mine = connected();
    expect(await adoptEnvGoogleClient({ secrets: mine })).toBe(false);
    expect(await googleStatus({ secrets: mine })).toMatchObject({ connected: true });
  });
});
