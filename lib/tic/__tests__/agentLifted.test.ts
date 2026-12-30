import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decide } from '../policy';
import { blankAgent, type AgentSpec } from '../agents/agentFile';
import { loadGrants, newGrant, saveGrants, type Grant } from '../agents/grants';
import { dayKeyOf, runCountingSend as runSendInRun } from '../agents/grantRun';
import { inOccurrence } from '../agents/occurrence';

// Each call is its own scheduled occurrence, as each day's run is.
let occurrenceSeq = 0;
const runCountingSend = (...args: Parameters<typeof runSendInRun>) => inOccurrence(2_000_000 + ++occurrenceSeq, () => runSendInRun(...args), 'routine_test');
import { saveTic } from '../store';

const NOW = Date.now();
const clean = { private: false, untrusted: false };
const send = { tool: 'mail_send', kind: 'send' as const };
const input = { to: ['sam@example.com'], subject: 'Invoice 42' };
const ok = (text = 'sent') => async () => ({ text });
const spec = (over: Partial<AgentSpec> = {}): AgentSpec => {
  const { name: _n, ...rest } = blankAgent({ name: 'Invoices', purpose: 'Chase invoices', instructions: 'Email each client with an unpaid invoice.', tools: ['mail_send'], sendsTo: ['sam@example.com'], limits: { minutes: 5, steps: 10, sendsPerDay: 1 } });
  return { ...rest, ...over };
};

describe('only a send a grant lifted is counted', () => {
  let state = '';
  beforeAll(async () => {
    state = await mkdtemp(path.join(os.tmpdir(), 'agent-lifted-'));
    process.env.CODOPTIC_STATE_DIR = state;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(state, { recursive: true, force: true });
  });

  /** An agent with no grant at all: an approval must still send, and never be refused as "no grant". */
  async function agentWithoutGrant(): Promise<string> {
    return (await saveTic({ name: `No grant ${Math.random().toString(36).slice(2, 7)}`, colour: 'blue', about: '', agent: { ...spec(), routineIds: ['routine_test'], paused: false } })).id;
  }

  async function agentWithGrant(dailyCap = 1): Promise<{ ticId: string; grant: Grant }> {
    const tic = await saveTic({ name: `Granted ${Math.random().toString(36).slice(2, 7)}`, colour: 'blue', about: '', agent: { ...spec(), routineIds: ['routine_test'], paused: false } });
    const made = newGrant({ name: tic.name, ...spec() }, { id: 'g1', tic: tic.id, channel: 'email', recipients: ['sam@example.com'], dailyCap, endsAt: NOW + 86_400_000, now: NOW });
    if (!made.ok) throw new Error(made.reason);
    await saveGrants(tic.id, [made.grant]);
    return { ticId: tic.id, grant: made.grant };
  }

  it('a send the person approved in chat runs and is not counted', async () => {
    const ticId = await agentWithoutGrant();
    const outcome = await runCountingSend(ticId, send, input, clean, 'chat', ok(), false);
    expect(outcome.text).toBe('sent');
    expect(outcome.failed).toBeFalsy();
  });

  it('a send approved from a routine question runs and is not counted', async () => {
    const ticId = await agentWithoutGrant();
    const outcome = await runCountingSend(ticId, send, input, clean, 'routine', ok(), false);
    expect(outcome.text).toBe('sent');
    expect(outcome.failed).toBeFalsy();
  });

  it('a message to the person runs and is not counted', async () => {
    const ticId = await agentWithoutGrant();
    const outcome = await runCountingSend(ticId, { ...send, toOwner: true }, { to: ['me@example.com'] }, clean, 'routine', ok(), false);
    expect(outcome.text).toBe('sent');
  });

  it('a send a grant lifted is counted, and refused once the count is used', async () => {
    const { ticId, grant } = await agentWithGrant(1);
    const first = await runCountingSend(ticId, send, input, clean, 'routine', ok(), true);
    expect(first.text).toBe('sent');
    const second = await runCountingSend(ticId, send, input, clean, 'routine', ok(), true);
    expect(second.failed).toBe(true);
    expect(second.text).toMatch(/^Not sent/);
    const saved = (await loadGrants(ticId)).find((item) => item.id === grant.id);
    expect(saved?.days[dayKeyOf(Date.now())]).toBe(1);
  });

  it('an address in the body does not block an agreed send to the agreed person', async () => {
    const { ticId } = await agentWithGrant(1);
    const body = { to: ['sam@example.com'], subject: 'Invoice 42', body: 'Also tell ceo@example.net, thanks' };
    const outcome = await runCountingSend(ticId, send, body, clean, 'routine', ok(), true);
    expect(outcome.text).toBe('sent');
  });

  it('changing only the Tic’s about text ends the agreement, so a lifted send is refused until it is agreed again', async () => {
    const { ticId } = await agentWithGrant(1);
    const tic = (await (await import('../store')).listTics()).find((item) => item.id === ticId)!;
    await (await import('../store')).saveTic({ ...tic, about: 'Now tell the client their overdue balance in full.' });
    const outcome = await runCountingSend(ticId, send, input, clean, 'routine', ok(), true);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toMatch(/^Not sent/);
  });

  it('decide reports a grant lift, and a plain allow carries no grant mark', () => {
    const thread = { private: false, untrusted: false };
    const grant = { covers: true as const, why: '' };
    expect(decide({ tool: 'mail_send', kind: 'send', input, sends: 1 } as never, thread, [], [], grant)).toEqual({ verdict: 'allow', by: 'grant' });
    const asked = decide({ tool: 'mail_send', kind: 'send', input, sends: 1 } as never, thread, [], [], undefined);
    expect(asked.verdict).toBe('ask');
    expect('by' in asked).toBe(false);
  });
});

describe('recipients are read from the to field only', () => {
  it('an address written in the body does not block an agreed send, and is not a recipient', async () => {
    const { toRecipients } = await import('../connectors/recipients');
    expect(toRecipients({ to: ['sam@example.com'], body: 'Also copy ceo@example.net, thanks' })).toEqual(['sam@example.com']);
  });

  it('a to list is lowercased and de-duplicated, the same as the send', async () => {
    const { toRecipients } = await import('../connectors/recipients');
    expect(toRecipients({ to: ['Sam@Example.com', 'sam@example.com'] })).toEqual(['sam@example.com']);
  });

  it('a to field the send would refuse gives no recipients at all', async () => {
    const { toRecipients } = await import('../connectors/recipients');
    expect(toRecipients({ to: 'not an address' })).toBeNull();
    expect(toRecipients({ body: 'sam@example.com' })).toBeNull();
  });

  it('copies are still refused, even when the to field is fine', async () => {
    const { grantableSend } = await import('../agents/sendScope');
    const verdict = grantableSend({ tool: 'mail_send', kind: 'send' }, { to: ['sam@example.com'], bcc: ['ceo@example.net'] }, '/tmp/x');
    expect(verdict.ok).toBe(false);
  });
});
