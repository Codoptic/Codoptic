import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { ACCOUNT, type MicrosoftDeps } from '../client';
import { microsoftTools } from '../../tic/connectors/microsoft';
import type { TicTool, ToolContext } from '../../tic/tool';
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
  const wait = vi.fn(async () => undefined);
  const deps: MicrosoftDeps = { fetch: net.fetch, secrets, wait, maxWaitMs: 10_000, timeoutMs: 2_000, ...extra };
  const tools = microsoftTools(true, deps, { mail: true });
  const tool = (name: string): TicTool => {
    const found = tools.find((t) => t.spec.name === name);
    if (!found) throw new Error(`no tool ${name}`);
    return found;
  };
  return { net, tool, wait };
}
const mailRead = (url: string) => url.includes('/me/messages/m1');

describe('a busy server is not waited for ever', () => {
  it('a 429 with no Retry-After is asked again at most three times, then the busy sentence', async () => {
    const { net, tool, wait } = setup();
    net.faults.push({ match: (url, method) => method === 'GET' && mailRead(url), status: 429, times: 50 });
    const out = await tool('outlook_read').run({ id: 'm1' }, ctx);
    expect(out.failed).toBe(true);
    expect(out.text).toContain('Microsoft is busy');
    expect(net.seen.filter((s) => mailRead(s.url)).length).toBe(4);
    expect(wait).toHaveBeenCalledTimes(3);
  });

  it('the waits together stay within the limit: the call stops before the total passes it', async () => {
    const { net, tool, wait } = setup({ maxWaitMs: 10_000 });
    net.faults.push({ match: (url, method) => method === 'GET' && mailRead(url), status: 429, headers: { 'retry-after': '4' }, times: 50 });
    const out = await tool('outlook_read').run({ id: 'm1' }, ctx);
    expect(out.text).toContain('Microsoft is busy');
    expect(net.seen.filter((s) => mailRead(s.url)).length).toBe(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });
});

describe('a token request or a draft is described truthfully', () => {
  it('a token request that times out says Microsoft could not be reached, not that a change may have gone', async () => {
    const { net, tool } = setup();
    net.faults.push({ match: (url) => url.includes('/oauth2/v2.0/token'), kind: 'hang' });
    const out = await tool('outlook_read').run({ id: 'm1' }, ctx);
    expect(out.failed).toBe(true);
    expect(out.text).toContain('could not reach Microsoft');
    expect(out.text).not.toContain('not known whether');
    expect(out.text).not.toContain('Sent Items');
  });

  it('a draft whose outcome is unknown is to be looked for in Drafts, not Sent Items', async () => {
    const { net, tool } = setup();
    net.faults.push({ match: (url, method) => method === 'POST' && url.endsWith('/me/messages'), status: 500, times: 1 });
    const out = await tool('outlook_draft').run({ to: ['ann@example.com'], subject: 'Hi', body: 'x' }, ctx);
    expect(out.text).toContain('Drafts');
    expect(out.text).not.toContain('Sent Items');
  });
});

describe('a refresh asks for the scopes that were granted', () => {
  it('the refresh request carries the recorded Graph scopes and offline_access', async () => {
    const { net } = setup();
    const secrets = fakeSecrets({
      [ACCOUNT.clientId]: STAND_IN_CLIENT_ID,
      [ACCOUNT.refresh]: 'rt-0',
      [ACCOUNT.granted]: 'https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/User.Read openid',
    });
    const deps: MicrosoftDeps = { fetch: net.fetch, secrets, wait: async () => undefined, maxWaitMs: 10_000, timeoutMs: 2_000 };
    const [mail] = microsoftTools(true, deps, { mail: true }).filter((t) => t.spec.name === 'outlook_read');
    expect(mail).toBeDefined();
    await mail!.run({ id: 'm1' }, ctx);
    const refresh = net.seen.find((s) => s.url.includes('/oauth2/v2.0/token'));
    expect(refresh).toBeDefined();
    const scope = new URLSearchParams(refresh!.body).get('scope') ?? '';
    expect(scope.split(' ')).toEqual(expect.arrayContaining(['https://graph.microsoft.com/Mail.ReadWrite', 'https://graph.microsoft.com/User.Read', 'offline_access']));
    expect(scope.split(' ')).not.toContain('openid');
  });
});

describe('a refused refresh drops the sign-in only when the token has ended', () => {
  const refusedRefresh = async (description: string, error = 'invalid_grant') => {
    const net = microsoftStandIn(Date.parse('2027-01-01T00:00:00Z'));
    net.tokenRefusal = { status: 400, error, description };
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.refresh]: 'rt-0' });
    const deps: MicrosoftDeps = { fetch: net.fetch, secrets, wait: async () => undefined, maxWaitMs: 10_000, timeoutMs: 2_000 };
    const tool = microsoftTools(true, deps, { mail: true }).find((t) => t.spec.name === 'outlook_read')!;
    const out = await tool.run({ id: 'm1' }, ctx);
    return { out, kept: await secrets.get(ACCOUNT.refresh), ended: await secrets.get(ACCOUNT.ended) };
  };

  it('a consent refusal keeps the sign-in and says an administrator must allow it', async () => {
    const { out, kept, ended } = await refusedRefresh('AADSTS65001: The user or administrator has not consented to use the application.');
    expect(kept).toBe('rt-0');
    expect(ended).toBeNull();
    expect(out.text).toContain('administrator');
  });

  it('an invalid grant with no sign of expiry or revocation keeps the sign-in', async () => {
    const { kept, ended } = await refusedRefresh('Something else went wrong.');
    expect(kept).toBe('rt-0');
    expect(ended).toBeNull();
  });

  it('an expired or revoked token drops the sign-in and says so', async () => {
    const { out, kept, ended } = await refusedRefresh('AADSTS700082: The refresh token has expired due to inactivity.');
    expect(kept).toBeNull();
    expect(ended).not.toBeNull();
    expect(out.text).toContain('no longer accepts');
  });
});

describe('an approval names the chat or file, from what was listed or read', () => {
  const chats = [
    { id: '19:a@thread.v2', topic: 'Project Falcon', chatType: 'group', members: [{ displayName: 'Ann' }] },
    { id: '19:b@unq.gbl.spaces', topic: null, chatType: 'oneOnOne', members: [{ displayName: 'Ann' }, { displayName: 'Bo Lee' }] },
  ];
  function allSetup() {
    const net = microsoftStandIn(Date.parse('2027-01-01T00:00:00Z'));
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.refresh]: 'rt-0' });
    const deps: MicrosoftDeps = { fetch: net.fetch, secrets, wait: async () => undefined, maxWaitMs: 10_000, timeoutMs: 2_000 };
    const tools = microsoftTools(true, deps, { teams: true, files: true });
    const tool = (name: string): TicTool => {
      const found = tools.find((t) => t.spec.name === name);
      if (!found) throw new Error(`no tool ${name}`);
      return found;
    };
    return { net, tool };
  }

  it('a Teams send names a listed chat by its topic', async () => {
    const { net, tool } = allSetup();
    net.routes.unshift({ match: (url, method) => method === 'GET' && url.includes('/me/chats?'), handle: () => ({ json: { value: chats } }) });
    await tool('teams_chats').run({}, ctx);
    const action = tool('teams_send_chat').describe({ chat_id: '19:a@thread.v2', text: 'Ready?' });
    expect(action.kind).toBe('send');
    expect(action.preview).toContain('Project Falcon');
    expect(action.preview).toContain('Ready?');
    expect(action.preview).not.toContain('19:a@thread.v2');
  });

  it('a one-to-one chat with no topic is named by the people in it', async () => {
    const { net, tool } = allSetup();
    net.routes.unshift({ match: (url, method) => method === 'GET' && url.includes('/me/chats?'), handle: () => ({ json: { value: chats } }) });
    await tool('teams_chats').run({}, ctx);
    expect(tool('teams_send_chat').describe({ chat_id: '19:b@unq.gbl.spaces', text: 'Hi' }).preview).toContain('Bo Lee');
  });

  it('a chat nobody listed is not asked about: it is refused before any send', async () => {
    const { net, tool } = allSetup();
    const action = tool('teams_send_chat').describe({ chat_id: '19:zz@thread.v2', text: 'Hi' });
    expect(action.kind).toBe('read');
    expect(action.preview).toBeUndefined();
    const out = await tool('teams_send_chat').run({ chat_id: '19:zz@thread.v2', text: 'Hi' }, ctx);
    expect(out.failed).toBe(true);
    expect(out.text).toContain('List the Teams chats first');
    expect(net.seen.filter((s) => s.method === 'POST').length).toBe(0);
  });

  it('an overwrite names the file and its folder, not the id, from the search that listed it', async () => {
    const { net, tool } = allSetup();
    net.routes.unshift({
      match: (url, method) => method === 'GET' && url.includes('/root/search('),
      handle: () => ({ json: { value: [{ id: 'f1', name: 'Notes.txt', size: 5, lastModifiedDateTime: '2027-01-01T00:00:00Z', parentReference: { path: '/drive/root:/Work/2027' } }] } }),
    });
    await tool('files_search').run({ query: 'notes' }, ctx);
    const action = tool('files_overwrite').describe({ id: 'f1', etag: 'e1', text: 'new words' });
    expect(action.kind).toBe('delete');
    expect(action.preview).toContain('Notes.txt');
    expect(action.preview).toContain('Work/2027');
    expect(action.preview).not.toContain('(id f1)');
  });

  it('an overwrite of a file nobody read or listed is refused before any write', async () => {
    const { net, tool } = allSetup();
    const out = await tool('files_overwrite').run({ id: 'f9', etag: 'e1', text: 'x' }, ctx);
    expect(out.failed).toBe(true);
    expect(out.text).toContain('files_read');
    expect(net.seen.filter((s) => s.method === 'PUT').length).toBe(0);
  });
});

describe('a failed sign-in is kept and shown, and the browser is not told it worked', () => {
  const http = require('node:http') as typeof import('node:http');
  /** Plays the browser: sends the reply to the loopback listener, and returns its status and words. */
  function browserReply(url: string): Promise<{ status: number; body: string }> {
    const authorize = new URL(url);
    const redirect = new URL(authorize.searchParams.get('redirect_uri') ?? '');
    const query = new URLSearchParams({ code: 'good-code', state: authorize.searchParams.get('state') ?? '' });
    return new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port: Number(redirect.port), path: `/?${query}` }, (res) => {
        let body = '';
        res.on('data', (chunk: Buffer) => (body += chunk.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject);
    });
  }
  async function waitForStatus(read: () => Promise<{ lastFailure?: string }>): Promise<string | undefined> {
    for (let i = 0; i < 200; i++) {
      const found = (await read()).lastFailure;
      if (found) return found;
      await new Promise((done) => setTimeout(done, 10));
    }
    return undefined;
  }

  it('an administrator’s refusal at the exchange is kept for the card, and the tab says so', async () => {
    const { startMicrosoftConnect, microsoftStatus } = await import('../signIn');
    const net = microsoftStandIn(Date.parse('2027-01-01T00:00:00Z'));
    net.tokenRefusal = { status: 400, error: 'invalid_grant', description: 'AADSTS65004: User declined to consent to access the app.' };
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID });
    const deps: MicrosoftDeps = { fetch: net.fetch, secrets, wait: async () => undefined, timeoutMs: 2_000 };
    const { url } = await startMicrosoftConnect(deps, ['mail']);
    const reply = await browserReply(url);
    expect(reply.body).not.toMatch(/Connected/);
    expect(reply.body).toMatch(/could not finish the sign-in/);
    const failure = await waitForStatus(() => microsoftStatus({ secrets }));
    expect(failure).toMatch(/administrator/);
    expect(failure).not.toContain('AADSTS');
  });
});
