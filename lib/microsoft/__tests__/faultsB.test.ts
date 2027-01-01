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
