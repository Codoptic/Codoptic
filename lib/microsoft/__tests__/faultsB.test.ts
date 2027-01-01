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
