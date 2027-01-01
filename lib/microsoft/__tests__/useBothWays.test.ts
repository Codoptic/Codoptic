/**
 * Microsoft 365 in both places it is used: Tic (through the real turn loop, with a scripted model) and the coding agent (through the
 * built-in server over the SDK's in-memory link, with the same gate the executor uses). Off by default; a switch change mid-session.
 * Nothing here reaches a Microsoft host: the stand-in answers every call.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { AppRun } from '../../code-space/runtime/mcp/appRun';
import { ACCOUNT, type MicrosoftDeps } from '../client';
import { microsoftCodeSpec, MICROSOFT_BUILTIN_NAME } from '../codeSpec';
import { createMicrosoftServer } from '../server';
import { microsoftTools } from '../../tic/connectors/microsoft';
import { runTic, type TicDeps } from '../../tic/loop';
import { firstTic, readState } from '../../tic/store';
import { call, clock, scripted, standardTools, turn, useStateDir } from '../../tic/__tests__/adversary-harness';
import type { ToolSpec } from '@/lib/agent/providers/types';
import { STAND_IN_CLIENT_ID, fakeSecrets, microsoftStandIn, type MicrosoftStandIn } from './standIn';
import { codeNames } from '../names';

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = vi.fn(async () => { throw new Error('a test called the global fetch'); }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const ALL = { mail: true, calendar: true, teams: true, channels: true, files: true } as const;
function stand(): MicrosoftStandIn {
  const net = microsoftStandIn(Date.parse('2027-01-01T00:00:00Z'));
  net.routes.unshift(
    { match: (url) => url.includes('/me/messages?'), handle: () => ({ json: { value: [{ id: 'm1', subject: 'Invoice 9', from: { emailAddress: { address: 'ann@example.com' } }, receivedDateTime: '2027-01-01' }] } }) },
    { match: (url) => url.includes('/me/messages/m1'), handle: () => ({ json: { subject: 'Invoice 9', body: { contentType: 'html', content: '<p>Pay by Friday</p>' } } }) },
    { match: (url, method) => method === 'POST' && url.endsWith('/me/messages'), handle: () => ({ json: { id: 'd1' } }) },
    { match: (url) => url.includes('/me/calendarView'), handle: () => ({ json: { value: [] } }) },
    { match: (url, method) => method === 'POST' && url.endsWith('/me/events'), handle: () => ({ json: { id: 'e1' } }) },
    { match: (url) => url.includes('/chats/') && url.includes('/messages'), handle: () => ({ json: { value: [{ messageType: 'message', from: { user: { displayName: 'Bo' } }, body: { contentType: 'text', content: 'Standup moved' } }] } }) },
    { match: (url) => url.includes('/search(q='), handle: () => ({ json: { value: [{ id: 'f1', name: 'Plan.txt', size: 4, lastModifiedDateTime: '2027-01-01' }] } }) },
    { match: (url) => url.endsWith('/items/f1?$select=id,name,size,eTag,file,parentReference'), handle: () => ({ json: { id: 'f1', name: 'Plan.txt', size: 4, eTag: '"v1"' } }) },
    { match: (url) => url.endsWith('/items/f1/content'), handle: () => ({ text: 'plan' }) },
  );
  return net;
}

describe('Microsoft 365 is off by default, in Tic and in Code', () => {
  it('no Microsoft tool is listed for Tic until its switch is on', () => {
    expect(microsoftTools(false, {}, ALL)).toEqual([]);
    expect(microsoftTools(true, {}, {})).toEqual([]);
  });

  it('Code gets the Microsoft server only when Code’s switch is on and at least one app is on', () => {
    expect(microsoftCodeSpec(undefined)).toBeUndefined();
    expect(microsoftCodeSpec({ on: true })).toBeUndefined();
    expect(microsoftCodeSpec({ on: true, code: true, apps: {} })).toBeUndefined();
    expect(microsoftCodeSpec({ on: false, code: true, apps: { mail: true } })).toBeUndefined();
    expect(microsoftCodeSpec({ on: true, code: true, apps: { mail: true } })).toMatchObject({ transport: 'builtin', builtin: 'microsoft', name: MICROSOFT_BUILTIN_NAME, apps: ['mail'] });
  });
});

describe('the coding agent: the built-in server and its gate', () => {
  const run = new AppRun(new Map(), [], () => new Set());
  const name = (tool: string) => `mcp__${MICROSOFT_BUILTIN_NAME}__${tool}`;

  it('a send asks every time, a read runs, and an overwrite asks', () => {
    // An overwrite asks only for a file the run has read or listed: the name is shown from that.
    codeNames.rememberFile('f1', 'Plan.txt', 'Work');
    expect(run.gateFor(name('outlook_send'), 'full_access_local', false, { to: ['ann@example.com'], subject: 'Hi', body: 'x' }).action).toBe('ask_every_time');
    expect(run.gateFor(name('outlook_search'), 'full_access_local', false, { query: 'x' }).action).toBe('run');
    expect(run.gateFor(name('files_overwrite'), 'full_access_local', false, { id: 'f1', etag: '"v"', text: 'x' }).action).toBe('ask_every_time');
  });

  it('ten ordinary requests through the server, over the SDK’s in-memory link, with the person’s switches', async () => {
    const net = stand();
    const deps: MicrosoftDeps = { fetch: net.fetch, secrets: fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.refresh]: 'rt-0' }), timeoutMs: 2_000, wait: async () => undefined };
    const server = createMicrosoftServer(deps, ['mail', 'calendar', 'teams', 'files']);
    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    await server.connect(serverEnd as never);
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(clientEnd as never);
    const listed = (await client.listTools()).tools.map((t) => t.name);
    expect(listed).toEqual(expect.arrayContaining(['outlook_search', 'outlook_send', 'teams_chat_messages', 'files_read']));
    expect(listed).not.toContain('teams_channel_messages');
    const requests: Array<[string, Record<string, unknown>]> = [
      ['outlook_search', { query: 'invoice' }],
      ['outlook_read', { id: 'm1' }],
      ['outlook_draft', { to: ['ann@example.com'], subject: 'Re: invoice', body: 'Thanks' }],
      ['outlook_events', { from: '2027-01-02T00:00:00+11:00', to: '2027-01-03T00:00:00+11:00' }],
      ['outlook_add_event', { title: 'Lunch', start: '2027-01-02T12:00:00+11:00', end: '2027-01-02T13:00:00+11:00' }],
      ['teams_chat_messages', { chat_id: '19:abc@thread.v2' }],
      ['files_search', { query: 'plan' }],
      ['files_read', { id: 'f1' }],
      ['outlook_search', { query: 'standup' }],
      ['outlook_read', { id: 'm1' }],
    ];
    const texts: string[] = [];
    for (const [tool, args] of requests) {
      const result = await client.callTool({ name: tool, arguments: args });
      expect(result.isError).toBeFalsy();
      texts.push(String((result.content as Array<{ text: string }>)[0]?.text ?? ''));
    }
    expect(texts[0]).toContain('Invoice 9');
    expect(texts[1]).toContain('Pay by Friday');
    expect(texts[7]).toContain('plan');
    expect(net.seen.some((s) => s.url.endsWith('/me/sendMail'))).toBe(false);
    await client.close();
  });

  it('a switch change mid-session: a server for the new switches no longer lists the mail tools', async () => {
    const deps: MicrosoftDeps = { fetch: stand().fetch, secrets: fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.refresh]: 'rt-0' }) };
    const before = createMicrosoftServer(deps, ['mail', 'calendar']);
    const after = createMicrosoftServer(deps, ['calendar']);
    const names = async (server: ReturnType<typeof createMicrosoftServer>) => {
      const [c, s] = InMemoryTransport.createLinkedPair();
      await server.connect(s as never);
      const client = new Client({ name: 'x', version: '1' });
      await client.connect(c as never);
      const tools = (await client.listTools()).tools.map((t) => t.name);
      await client.close();
      return tools;
    };
    expect(await names(before)).toContain('outlook_send');
    expect(await names(after)).not.toContain('outlook_send');
    expect(await names(after)).toContain('outlook_events');
  });
});

// The shared harness helper sets a temporary state folder for each test (the same call lib/tic/__tests__ makes).
// eslint-disable-next-line react-hooks/rules-of-hooks
useStateDir();

describe('Tic: the real turn loop, with a scripted model', () => {
  const t = clock();
  async function oneTurn(tools: ReturnType<typeof microsoftTools>, script: ReturnType<typeof turn>[], text: string) {
    const tic = await firstTic();
    const seen: Array<{ tools: ToolSpec[]; private: boolean }> = [];
    const model = scripted(script);
    const spying: TicDeps['model'] = (messages, specs, facts, signal) => {
      seen.push({ tools: specs, private: facts.private });
      return model.model(messages, specs, facts, signal);
    };
    await runTic(tic.id, { text, via: 'phone' }, { tools: [...standardTools([]), ...tools], model: spying, now: t.now });
    return { id: tic.id, seen };
  }

  it('ten ordinary requests: reads run, drafts and invitations-free events change the calendar, sends and overwrites wait for a yes', async () => {
    const net = stand();
    const deps: MicrosoftDeps = { fetch: net.fetch, secrets: fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.refresh]: 'rt-0' }), wait: async () => undefined };
    const tools = microsoftTools(true, deps, ALL);
    const steps: Array<[string, Record<string, unknown>]> = [
      ['outlook_search', { query: 'invoice' }],
      ['outlook_read', { id: 'm1' }],
      ['outlook_draft', { to: ['ann@example.com'], subject: 'Re: invoice', body: 'Thanks' }],
      ['outlook_events', { from: '2027-01-02T00:00:00+11:00', to: '2027-01-03T00:00:00+11:00' }],
      ['outlook_add_event', { title: 'Lunch', start: '2027-01-02T12:00:00+11:00', end: '2027-01-02T13:00:00+11:00' }],
      ['teams_chat_messages', { chat_id: '19:abc@thread.v2' }],
      ['files_search', { query: 'plan' }],
      ['files_read', { id: 'f1' }],
      ['outlook_send', { to: ['ann@example.com'], subject: 'Hi', body: 'Hello' }],
      ['files_overwrite', { id: 'f1', etag: '"v1"', text: 'new' }],
    ];
    let last: { id: string; seen: Array<{ tools: ToolSpec[]; private: boolean }> } | undefined;
    for (const [i, [tool, input]] of steps.entries()) {
      last = await oneTurn(tools, [turn('', [call(`c${i}`, tool, input)]), turn(`Done step ${i + 1}.`)], `request ${i + 1}`);
    }
    const state = await readState(last!.id);
    const waiting = state.approvals.filter((a) => a.status === 'waiting').map((a) => a.tool);
    expect(waiting).toEqual(expect.arrayContaining(['outlook_send', 'files_overwrite']));
    // Sends and overwrites never ran: the stand-in saw no send and no content write.
    expect(net.seen.some((s) => s.url.endsWith('/me/sendMail'))).toBe(false);
    expect(net.seen.some((s) => s.method === 'PUT' && s.url.endsWith('/items/f1/content'))).toBe(false);
    // Private results keep the conversation private for the local model only.
    expect(last!.seen.some((s) => s.private)).toBe(true);
  });

  it('a switch change mid-session: after Microsoft is switched off, the next turn offers no Microsoft tool', async () => {
    const net = stand();
    const deps: MicrosoftDeps = { fetch: net.fetch, secrets: fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.refresh]: 'rt-0' }), wait: async () => undefined };
    const onTurn = await oneTurn(microsoftTools(true, deps, ALL), [turn('Hi.')], 'hello');
    expect(onTurn.seen[0]?.tools.map((s) => s.name)).toContain('outlook_search');
    const offTurn = await oneTurn(microsoftTools(false, deps, ALL), [turn('Hi again.')], 'hello again');
    expect(offTurn.seen[0]?.tools.map((s) => s.name) ?? []).not.toContain('outlook_search');
  });
});
