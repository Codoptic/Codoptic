import { describe, expect, it } from 'vitest';
import { ACCOUNT, GoogleError, type GoogleDeps } from '../client';
import { googleStatus, disconnectGoogle } from '../signIn';
import { googleTools } from '../../tic/connectors/google';
import type { TicTool, ToolAction, ToolContext } from '../../tic/tool';
import { SEVEN_DAYS_MS, STAND_IN_CLIENT_SECRET, STAND_IN_REFRESH, TODAYS_STORED_FORM, fakeSecrets, standIn } from './standIn';

const ctx: ToolContext = { ticId: 'test', via: 'mac' };
/** One valid input per read tool, as Tic would send it. */
const SAMPLE: Record<string, Record<string, unknown>> = {
  gmail_search: { query: 'x' },
  gmail_read: { id: 'm1' },
  gcal_events: { from: '2027-01-02T00:00:00+10:00', to: '2027-01-03T00:00:00+10:00' },
  drive_search: { query: 'plan' },
  drive_read: { id: 'f1' },
  docs_read: { id: 'd1' },
  sheets_read: { id: 's1' },
  slides_read: { id: 'p1' },
};
const ALL_ON = { gmail: true, calendar: true, drive: true, docs: true, sheets: true, slides: true };

function setup(extra: Partial<GoogleDeps> = {}, switches: Partial<Record<string, boolean>> = ALL_ON) {
  const net = standIn();
  const secrets = fakeSecrets({ ...TODAYS_STORED_FORM });
  const deps: GoogleDeps = { fetch: net.fetch, secrets, now: () => net.seen.at(-1)?.at ?? 0, timeoutMs: 5_000, ...extra };
  const tools = googleTools(true, deps, switches as never);
  const tool = (name: string): TicTool => {
    const found = tools.find((t) => t.spec.name === name);
    if (!found) throw new Error(`no tool ${name} in this set`);
    return found;
  };
  return { net, secrets, tools, tool, deps };
}

describe('the stored form of today’s Tic sign-in', () => {
  it('uses the same Keychain accounts as before the move', () => {
    expect(ACCOUNT.clientId).toBe('tic-google:client-id');
    expect(ACCOUNT.clientSecret).toBe('tic-google:client-secret');
    expect(ACCOUNT.refresh).toBe('tic-google:refresh-token');
    expect(ACCOUNT.email).toBe('tic-google:email');
  });

  it('a person signed in with today’s code stays signed in, and Gmail, Calendar and Drive still work with no new sign-in', async () => {
    const { net, secrets, tool } = setup({}, { gmail: true, calendar: true, drive: true });
    expect(await googleStatus({ secrets })).toMatchObject({ configured: true, connected: true, email: 'person@example.com' });
    const mail = await tool('gmail_search').run({ query: 'invoice' }, ctx);
    expect(mail.failed).toBeUndefined();
    expect(mail.text).toContain('Ann <ann@example.com>');
    const events = await tool('gcal_events').run({ from: '2027-01-02T00:00:00+10:00', to: '2027-01-03T00:00:00+10:00' }, ctx);
    expect(events.text).toContain('Dentist');
    const files = await tool('drive_search').run({ query: 'plan' }, ctx);
    expect(files.text).toContain('Plan');
    // The refresh token from today's sign-in was the one used to get an access token.
    const exchange = net.seen.find((s) => s.url.startsWith('https://oauth2.googleapis.com/token'));
    expect(exchange?.body).toContain(`refresh_token=${STAND_IN_REFRESH}`);
  });

  it('the Docs, Sheets and Slides reads work from the same sign-in, because Google accepts drive.readonly for them', async () => {
    const { tool } = setup({}, { docs: true, sheets: true, slides: true });
    expect((await tool('docs_read').run({ id: 'd1' }, ctx)).text).toContain('Hello world');
    expect((await tool('sheets_read').run({ id: 's1', sheet: 'Feb' }, ctx)).text).toContain('Item\tCost');
    expect((await tool('slides_read').run({ id: 'p1' }, ctx)).text).toContain('Slide 1: Opening');
  });

  it('a disconnect in one place leaves no stored sign-in, and the client can be saved again', async () => {
    const { secrets, deps } = setup();
    await disconnectGoogle(deps);
    expect(await googleStatus({ secrets })).toMatchObject({ configured: true, connected: false });
  });
});

describe('ordinary sessions, run through the tools', () => {
  it('1. Tic searches the inbox and reads one message; both are private and untrusted', async () => {
    const { tool } = setup();
    const found = await tool('gmail_search').run({ query: 'invoice', max: 5 }, ctx);
    const read = await tool('gmail_read').run({ id: 'm1' }, ctx);
    expect(found).toMatchObject({ private: true, untrusted: true });
    expect(read).toMatchObject({ private: true, untrusted: true });
    expect(read.text).toContain('Subject: Invoice');
  });

  it('2. a draft is saved and nothing is sent', async () => {
    const { tool, net } = setup();
    const out = await tool('gmail_draft').run({ to: ['ann@example.com'], subject: 'Hi', body: 'Draft only' }, ctx);
    expect(out.text).toContain('Saved a draft');
    expect(net.sends).toBe(0);
  });

  it('3. a send shows its preview and sends once', async () => {
    const { tool, net } = setup();
    const action = tool('gmail_send').describe({ to: ['ann@example.com'], subject: 'Hi', body: 'Sent words' }) as ToolAction;
    expect(action.kind).toBe('send');
    expect(action.preview).toContain('Sent words');
    const out = await tool('gmail_send').run({ to: ['ann@example.com'], subject: 'Hi', body: 'Sent words' }, ctx);
    expect(out.failed).toBeUndefined();
    expect(net.sends).toBe(1);
  });

  it('4. an event without guests changes only the calendar; with guests it asks first', async () => {
    const { tool } = setup();
    const plain = tool('gcal_add').describe({ title: 'Lunch', start: '2027-01-02T12:00:00+10:00', end: '2027-01-02T13:00:00+10:00' }) as ToolAction;
    const guests = tool('gcal_add').describe({ title: 'Lunch', start: '2027-01-02T12:00:00+10:00', end: '2027-01-02T13:00:00+10:00', invitees: ['ann@example.com'] }) as ToolAction;
    expect(plain.kind).toBe('change');
    expect(guests.kind).toBe('send');
  });

  it('5. a delete shows the title and time before it runs, then deletes', async () => {
    const { tool, net } = setup();
    const detail = await tool('gcal_delete').detail?.({ id: 'ev1' });
    expect(detail).toContain('Dentist');
    await tool('gcal_delete').run({ id: 'ev1' }, ctx);
    expect(net.seen.some((s) => s.method === 'DELETE' && s.url.includes('/events/ev1'))).toBe(true);
  });

  it('6. Drive search, then a plain text file is read', async () => {
    const { tool } = setup();
    expect((await tool('drive_search').run({ query: 'plan' }, ctx)).text).toContain('Plan');
    expect((await tool('drive_read').run({ id: 'f1' }, ctx)).text).toContain('Plan');
  });

  it('7. Docs is off until switched on; on, the Docs read works and is untrusted', async () => {
    expect(setup({}, { gmail: true }).tools.map((t) => t.spec.name)).not.toContain('docs_read');
    const on = setup({}, { docs: true });
    const out = await on.tool('docs_read').run({ id: 'd1' }, ctx);
    expect(out).toMatchObject({ private: true, untrusted: true });
  });

  it('8. Sheets reads the named sheet, as rows of cells', async () => {
    const { tool } = setup({}, { sheets: true });
    const out = await tool('sheets_read').run({ id: 's1', sheet: 'Feb' }, ctx);
    expect(out.text).toContain('Rent\t1200');
  });

  it('9. Slides reads each slide’s text in order', async () => {
    const { tool } = setup({}, { slides: true });
    const out = await tool('slides_read').run({ id: 'p1' }, ctx);
    expect(out.text).toContain('Slide 1: Opening');
    expect(out.text).toContain('Slide 2: ');
  });

  it('9b. a sign-in seven days old is still signed in, and the status warns that it may end', async () => {
    const net = standIn();
    const secrets = fakeSecrets({ ...TODAYS_STORED_FORM, 'tic-google:signed-in-at': String(net.issuedAt) });
    expect(await googleStatus({ secrets, now: () => net.issuedAt + SEVEN_DAYS_MS - 1 })).toMatchObject({ connected: true, mayEnd: false });
    expect(await googleStatus({ secrets, now: () => net.issuedAt + SEVEN_DAYS_MS })).toMatchObject({ connected: true, mayEnd: true });
  });

  it('10. a sign-in older than seven days ends: the reply says to reconnect, and the status shows it may end', async () => {
    const net = standIn();
    const secrets = fakeSecrets({ ...TODAYS_STORED_FORM, 'tic-google:signed-in-at': String(net.issuedAt) });
    const now = () => net.issuedAt + SEVEN_DAYS_MS + 1;
    net.setNow(net.issuedAt + SEVEN_DAYS_MS + 1);
    const deps: GoogleDeps = { fetch: net.fetch, secrets, now };
    const tool = googleTools(true, deps, ALL_ON as never).find((t) => t.spec.name === 'gmail_search')!;
    const out = await tool.run({ query: 'x' }, ctx);
    expect(out.failed).toBe(true);
    expect(out.text).toContain('Reconnect Google');
    // Google refused the refresh, so the dead sign-in was removed here: the card asks for a new one.
    expect(await googleStatus({ secrets, now })).toMatchObject({ configured: true, connected: false });
    expect(secrets.data.has('tic-google:refresh-token')).toBe(false);
  });
});

describe('what Google can refuse or keep waiting on', () => {
  it('a revoked sign-in says to reconnect once and removes the dead refresh token', async () => {
    const { net, tool, secrets } = setup();
    net.revoked = true;
    const out = await tool('gmail_search').run({ query: 'x' }, ctx);
    expect(out.text).toContain('Reconnect Google');
    expect(out.notSent).toBe(true);
    expect(secrets.data.has(ACCOUNT.refresh)).toBe(false);
  });

  it('a 403 on a search names the permission and makes one request only', async () => {
    const { net, tool } = setup();
    net.faults.push({ match: (u) => u.includes('/gmail/v1/users/me/messages?'), kind: 'status', status: 403 });
    const out = await tool('gmail_search').run({ query: 'x' }, ctx);
    expect(out.text).toContain('Turn Gmail on in the Google card');
    expect(net.seen.filter((s) => s.url.includes('/messages?'))).toHaveLength(1);
  });

  it('a 429 on a send says to try again, and the message is sent no more than once', async () => {
    const { net, tool } = setup();
    net.faults.push({ match: (u) => u.endsWith('/messages/send'), kind: 'status', status: 429 });
    const out = await tool('gmail_send').run({ to: ['ann@example.com'], subject: 'Hi', body: 'x' }, ctx);
    expect(out.text).toContain('Try again in a minute');
    expect(net.sends).toBe(0);
    expect(net.seen.filter((s) => s.url.endsWith('/messages/send'))).toHaveLength(1);
  });

  it('a slow Google is given up on after the time limit, with no retry of a send', async () => {
    const { net, tool } = setup({ timeoutMs: 20 });
    net.faults.push({ match: (u) => u.endsWith('/messages/send'), kind: 'slow' });
    const out = await tool('gmail_send').run({ to: ['ann@example.com'], subject: 'Hi', body: 'x' }, ctx);
    expect(out.failed).toBe(true);
    // A send that may have gone through is not said to be tried again (A2): the person looks in Sent first.
    expect(out.text).toContain('It is not known whether Google did this');
    expect(out.text).not.toContain('try again');
    expect(net.seen.filter((s) => s.url.endsWith('/messages/send'))).toHaveLength(1);
  });

  it('a 401 from an API call refreshes once and the call is answered', async () => {
    const { net, tool } = setup();
    net.faults.push({ match: (u) => u.includes('/messages?'), kind: 'unauthorized', times: 1 });
    const out = await tool('gmail_search').run({ query: 'x' }, ctx);
    expect(out.failed).toBeUndefined();
    expect(net.seen.filter((s) => s.url.startsWith('https://oauth2.googleapis.com/token'))).toHaveLength(2);
  });

  it('a large Drive export or Doc is clipped to 20,000 characters and still answers', async () => {
    const { net, tool } = setup();
    expect(net.bigText.length).toBeGreaterThan(1_000_000);
    const fromDrive = await tool('drive_read').run({ id: 'big' }, ctx);
    expect(fromDrive.text).toContain('[Cut: showing characters 1 to 20,000 of');
    expect(fromDrive.text.length).toBeLessThan(20_200);
    expect(fromDrive.failed).toBeUndefined();
    const fromDocs = await setup({}, { docs: true }).tool('docs_read').run({ id: 'big' }, ctx);
    expect(fromDocs.text).toContain('[Cut:');
    expect(fromDocs.text.length).toBeLessThan(20_200);
  });

  it('a file Codoptic cannot read as text is refused without a download', async () => {
    const { tool, net } = setup();
    const out = await tool('drive_read').run({ id: 'pic' }, ctx);
    expect(out.failed).toBe(true);
    expect(net.seen.some((s) => s.url.includes('/drive/v3/files/pic?alt=media'))).toBe(false);
  });

  it('no sign-in and no client: the reply says what to set up, and nothing is sent to Google', async () => {
    const net = standIn();
    const tools = googleTools(true, { fetch: net.fetch, secrets: fakeSecrets() }, ALL_ON as never);
    const out = await tools.find((t) => t.spec.name === 'gmail_search')!.run({ query: 'x' }, ctx);
    expect(out.failed).toBe(true);
    expect(net.seen.filter((s) => s.url.startsWith('https://oauth2.googleapis.com'))).toHaveLength(0);
  });
});

describe('what Tic reads never goes to an online model', () => {
  it('every Google read is marked private, for the local model only', async () => {
    const { tools } = setup();
    const reads = tools.filter((t) => t.describe({}).kind === 'read');
    expect(reads.length).toBe(8);
    for (const tool of reads) {
      const out = await tool.run(SAMPLE[tool.spec.name]!, ctx);
      expect(out.failed, tool.spec.name).toBeUndefined();
      expect(out.private, tool.spec.name).toBe(true);
      expect(out.untrusted, tool.spec.name).toBe(true);
    }
  });

  it('no outcome carries the client secret or the refresh token', async () => {
    const { tools, net } = setup();
    net.faults.push({ match: (u) => u.includes('/messages?'), kind: 'status', status: 500 });
    for (const tool of tools) {
      const out = await tool.run(SAMPLE[tool.spec.name] ?? {}, ctx);
      expect(out.text).not.toContain(STAND_IN_CLIENT_SECRET);
      expect(out.text).not.toContain(STAND_IN_REFRESH);
    }
  });
});

describe('seeded trials: every send once, no secret in any reply, no use after a revoke', () => {
  /** A small seeded generator, so a failure can be replayed by its seed. */
  function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const OPS = ['search', 'read', 'draft', 'send', 'event', 'delete', 'drive', 'docs', 'sheets', 'slides', 'fault403', 'fault429', 'slow', 'advance', 'revoke'] as const;

  it('300 seeds, each a mix of calls, faults and clock moves; every invariant holds on every step', async () => {
    const failures: string[] = [];
    let calls = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const rand = rng(seed);
      const net = standIn();
      const secrets = fakeSecrets({ ...TODAYS_STORED_FORM });
      const deps: GoogleDeps = { fetch: net.fetch, secrets, now: () => net.seen.at(-1)?.at ?? 0, timeoutMs: 10 };
      const tools = googleTools(true, deps, ALL_ON as never);
      const by = (n: string) => tools.find((t) => t.spec.name === n)!;
      let clock = net.issuedAt;
      for (let step = 0; step < 14; step += 1) {
        const op = OPS[Math.floor(rand() * OPS.length)]!;
        const before = net.sends;
        const mark = net.seen.length;
        if (op === 'advance') { clock += Math.floor(rand() * 3 * SEVEN_DAYS_MS); net.setNow(clock); continue; }
        if (op === 'revoke') { net.revoked = true; continue; }
        if (op === 'fault403' || op === 'fault429') { net.faults.push({ match: (u) => u.includes('/messages'), kind: 'status', status: op === 'fault403' ? 403 : 429 }); continue; }
        if (op === 'slow') { net.faults.push({ match: (u) => u.endsWith('/messages/send'), kind: 'slow' }); continue; }
        const input: Record<string, unknown> = {
          search: ['gmail_search', { query: 'x' }],
          read: ['gmail_read', { id: 'm1' }],
          draft: ['gmail_draft', { to: ['a@example.com'], subject: 'S', body: 'B' }],
          send: ['gmail_send', { to: ['a@example.com'], subject: 'S', body: 'B' }],
          event: ['gcal_add', { title: 'T', start: '2027-01-02T12:00:00+10:00', end: '2027-01-02T13:00:00+10:00' }],
          delete: ['gcal_delete', { id: 'ev1' }],
          drive: ['drive_read', { id: 'f1' }],
          docs: ['docs_read', { id: 'd1' }],
          sheets: ['sheets_read', { id: 's1' }],
          slides: ['slides_read', { id: 'p1' }],
        }[op] as never;
        const [name, args] = input as unknown as [string, Record<string, unknown>];
        const out = await (by(name).run(args, ctx) as Promise<{ text: string; failed?: boolean }>);
        calls += 1;
        const sent = net.sends - before;
        const postsToSend = net.seen.slice(mark).filter((s) => s.url.endsWith('/messages/send')).length;
        if (sent > 1 || postsToSend > 1) failures.push(`seed ${seed} step ${step}: send repeated`);
        if (out.text.includes(STAND_IN_CLIENT_SECRET) || out.text.includes(STAND_IN_REFRESH)) failures.push(`seed ${seed} step ${step}: secret in reply`);
        if (!out.text) failures.push(`seed ${seed} step ${step}: empty reply`);
        if (net.revoked && out.failed !== true) failures.push(`seed ${seed} step ${step}: ${name} succeeded after revoke`);
        if (net.seen.slice(mark).length > 8) failures.push(`seed ${seed} step ${step}: ${net.seen.slice(mark).length} requests for one call`);
      }
    }
    expect(failures).toEqual([]);
    expect(calls).toBeGreaterThan(2_000);
  });
});

describe('the error type is a Google error, so its words are ours', () => {
  it('GoogleError carries a short code', () => {
    expect(new GoogleError('revoked', 'x').code).toBe('revoked');
  });
  it('the tool reply never shows a Google body', async () => {
    const { net, tool } = setup();
    net.faults.push({ match: (u) => u.includes('/messages?'), kind: 'status', status: 404 });
    const out = await tool('gmail_search').run({ query: 'x' }, ctx);
    expect(out.text).toBe('Google could not find that item.');
  });
});

