/**
 * A yes comes in a later turn, and often after a restart: the tools are built anew then, and know no names. What was approved still
 * runs. And a call judged before the chat's name was known never runs without a question, whatever is learned in between.
 */
import { describe, expect, it } from 'vitest';
import { gateBuiltinTool } from '@/lib/code-space/runtime/mcp/appGate';
import { answerApproval, runTic } from '../../tic/loop';
import { firstTic, readState } from '../../tic/store';
import { call, clock, scripted, turn, useStateDir as stateDirForEach } from '../../tic/__tests__/adversary-harness';
import { microsoftTools } from '../../tic/connectors/microsoft';
import { ACCOUNT, type MicrosoftDeps } from '../client';
import { MicrosoftNames } from '../names';
import { createMicrosoftServer, describeMicrosoftCall } from '../server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { STAND_IN_CLIENT_ID, fakeSecrets, microsoftStandIn } from './standIn';

stateDirForEach();

const CHAT = '19:a@thread.v2';
const SEND = 'mcp__codoptic-microsoft__teams_send_chat';

function setUp() {
  const net = microsoftStandIn(Date.parse('2027-01-01T00:00:00Z'));
  const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.refresh]: 'rt-0' });
  const deps: MicrosoftDeps = { fetch: net.fetch, secrets, wait: async () => undefined, maxWaitMs: 10_000, timeoutMs: 2_000 };
  const chat = { id: CHAT, topic: 'Project Falcon', chatType: 'group', members: [{ displayName: 'Ann' }] };
  net.routes.unshift(
    { match: (url, method) => method === 'GET' && url.includes('/me/chats?'), handle: () => ({ json: { value: [chat] } }) },
    { match: (url, method) => method === 'GET' && url.includes('/chats/') && !url.includes('/messages'), handle: () => ({ json: chat }) },
    { match: (url, method) => method === 'GET' && url.includes('/items/f1') && !url.includes('/content'), handle: () => ({ json: { id: 'f1', name: 'Notes.txt', parentReference: { path: '/drive/root:/Work/2027' } } }) },
    { match: (url, method) => method === 'PUT' && url.includes('/items/f1/content'), handle: () => ({ json: { id: 'f1' } }) },
    { match: (url, method) => method === 'POST' && url.includes('/messages'), handle: () => ({ status: 201, json: { id: 'sent-1' } }) },
  );
  /** As Tic's service does it: the tools are built anew for every turn. */
  const tools = () => microsoftTools(true, deps, { teams: true, files: true });
  return { net, deps, tools, sent: () => net.seen.filter((hit) => hit.method === 'POST' && hit.url.includes('/messages')), put: () => net.seen.filter((hit) => hit.method === 'PUT') };
}

describe('Tic: a Microsoft request approved in a later turn', () => {
  it('asks with the chat’s name, looked up by its id, and sends once the person says yes', async () => {
    const ms = setUp();
    const tic = await firstTic();
    const t = clock();
    const { model } = scripted([turn('', [call('s1', 'teams_send_chat', { chat_id: CHAT, text: 'Ready?' })]), turn('Waiting for your yes.')]);
    await runTic(tic.id, { text: 'ask the Falcon chat if they are ready', via: 'mac' }, { tools: ms.tools(), model, now: t.now });
    const approval = (await readState(tic.id)).approvals.find((item) => item.status === 'waiting');
    expect(approval?.preview).toContain('Project Falcon');
    expect(approval?.preview).toContain('Ready?');
    expect(ms.sent()).toHaveLength(0);
    await answerApproval(tic.id, approval!.id, true, { via: 'mac' }, { tools: ms.tools(), model: scripted([turn('Sent.')]).model, now: t.now });
    expect(ms.sent()).toHaveLength(1);
  });

  it('does the same for a file it overwrites', async () => {
    const ms = setUp();
    const tic = await firstTic();
    const t = clock();
    const { model } = scripted([turn('', [call('o1', 'files_overwrite', { id: 'f1', etag: 'e1', text: 'new words' })]), turn('Waiting for your yes.')]);
    await runTic(tic.id, { text: 'update my notes', via: 'mac' }, { tools: ms.tools(), model, now: t.now });
    const approval = (await readState(tic.id)).approvals.find((item) => item.status === 'waiting');
    expect(approval?.preview).toContain('Notes.txt in Work/2027');
    expect(ms.put()).toHaveLength(0);
    await answerApproval(tic.id, approval!.id, true, { via: 'mac' }, { tools: ms.tools(), model: scripted([turn('Done.')]).model, now: t.now });
    expect(ms.put()).toHaveLength(1);
  });

  it('asks all the same when the name cannot be looked up, and says so', async () => {
    const ms = setUp();
    ms.net.faults.push({ match: (url, method) => method === 'GET' && url.includes('/chats/'), status: 404, times: 9 });
    const tic = await firstTic();
    const { model } = scripted([turn('', [call('s1', 'teams_send_chat', { chat_id: CHAT, text: 'Ready?' })]), turn('Waiting.')]);
    await runTic(tic.id, { text: 'write to them', via: 'mac' }, { tools: ms.tools(), model, now: clock().now });
    const approval = (await readState(tic.id)).approvals.find((item) => item.status === 'waiting');
    expect(approval?.preview).toContain('Codoptic could not look up');
    expect(ms.sent()).toHaveLength(0);
  });
});

describe('Code: a Microsoft call judged before the name was known', () => {
  it('is refused at the gate, never run as a read, even when the chat is listed a moment later', async () => {
    const names = new MicrosoftNames();
    const early = gateBuiltinTool(SEND, describeMicrosoftCall(SEND, { chat_id: CHAT, text: 'Ready?' }, names), 'auto_safe_tools');
    expect(early.action).toBe('refuse');
    expect(early.recoverable).toBe(true);
    expect(early.message).toContain('teams_chats');
    names.rememberChat(CHAT, 'Project Falcon', []);
    const later = gateBuiltinTool(SEND, describeMicrosoftCall(SEND, { chat_id: CHAT, text: 'Ready?' }, names), 'auto_safe_tools');
    expect(later.action).toBe('ask_every_time');
    expect(later.reason).toContain('Project Falcon');
  });

  it('sends what was approved with a name, also from a server started since', async () => {
    const ms = setUp();
    const server = createMicrosoftServer(ms.deps, ['teams']);
    const client = new Client({ name: 'test', version: '1' });
    const [near, far] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(far), client.connect(near)]);
    const reply = await client.callTool({ name: 'teams_send_chat', arguments: { chat_id: CHAT, text: 'Ready?' } });
    await client.close();
    expect(reply.isError).toBe(false);
    expect(ms.sent()).toHaveLength(1);
  });
});
