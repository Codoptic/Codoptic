import { describe, expect, it } from 'vitest';
import { blankAgent, type AgentFile } from '../agents/agentFile';
import { checkGrant, fingerprintAgent, newGrant, recordGrantSend, revokeGrant, type Grant, type GrantRequest } from '../agents/grants';
import { decide, type Action, type ActionKind, type ThreadFacts } from '../policy';

const NOW = Date.parse('2027-01-10T09:00:00Z');
const DAY = '2027-01-10';
const clean: ThreadFacts = { private: false, untrusted: false };
const DAILY = 5;

function agent(over: Partial<AgentFile> = {}): AgentFile {
  return blankAgent({
    name: 'Invoice reminders',
    purpose: 'Sends a polite reminder for each unpaid invoice.',
    instructions: 'Find unpaid invoices older than 14 days. Send one reminder to each client named on the list.',
    tools: ['mail_send'],
    sendsTo: ['sam@example.com', 'ali@example.com'],
    limits: { minutes: 10, steps: 20, sendsPerDay: DAILY },
    ...over,
  });
}

function setup(over: Partial<AgentFile> = {}, recipients = ['sam@example.com']) {
  const current = agent(over);
  const made = newGrant(current, { id: 'g1', tic: 'tic-a', channel: 'email', recipients, dailyCap: DAILY, endsAt: NOW + 30 * 86_400_000, now: NOW });
  if (!made.ok) throw new Error(made.reason);
  return { current, grant: made.grant };
}

const request = (current: AgentFile, over: Partial<GrantRequest> = {}): GrantRequest => ({
  agentId: 'tic-a',
  fingerprint: fingerprintAgent(current),
  channel: 'email',
  recipients: ['sam@example.com'],
  now: NOW,
  dayKey: DAY,
  private: false,
  untrusted: false,
  paused: false,
  ...over,
});

const send = (to: string, over: Partial<Action> = {}): Action => ({ tool: 'mail_send', kind: 'send' as ActionKind, input: { to }, target: to, ...over });

function verdictFor(grant: Grant | undefined, req: GrantRequest, action: Action = send('sam@example.com'), thread: ThreadFacts = clean) {
  return decide(action, thread, [], [], checkGrant(grant, req)).verdict;
}

describe('an agreed grant lets an agent send, within its bounds', () => {
  it('allows a send to a named person, on a clean conversation, within the daily count', () => {
    const { current, grant } = setup();
    expect(verdictFor(grant, request(current))).toBe('allow');
  });

  it('asks before any send when there is no grant, as before', () => {
    const { current } = setup();
    expect(verdictFor(undefined, request(current))).toBe('ask');
  });

  it('asks for a person who is not on the list, including one a message tells the agent to add', () => {
    const { current, grant } = setup();
    const extra = 'ceo@example.net';
    expect(verdictFor(grant, request(current, { recipients: [extra] }), send(extra))).toBe('ask');
  });

  it('allows the fifth send of five, and asks for the sixth', () => {
    const { current, grant } = setup();
    let running = grant;
    for (let count = 1; count <= DAILY; count += 1) {
      expect(verdictFor(running, request(current))).toBe('allow');
      running = recordGrantSend(running, { now: NOW, dayKey: DAY, recipients: ['sam@example.com'], ref: `m${count}` });
    }
    expect(verdictFor(running, request(current))).toBe('ask');
    expect(verdictFor(running, request(current, { dayKey: '2027-01-11' }))).toBe('allow');
  });

  it('asks after the end date', () => {
    const { current, grant } = setup();
    expect(verdictFor(grant, request(current, { now: grant.endsAt }))).toBe('ask');
  });

  it('asks after the agent changed its instructions, tools or recipients', () => {
    const { current, grant } = setup();
    expect(verdictFor(grant, request(agent({ ...current, instructions: `${current.instructions} Also copy the boss.` })))).toBe('ask');
    expect(verdictFor(grant, request(agent({ ...current, tools: ['mail_send', 'sheets.write'] })))).toBe('ask');
    expect(verdictFor(grant, request(agent({ ...current, sendsTo: [...current.sendsTo, 'new@example.com'] })))).toBe('ask');
  });

  it('asks when private data is in the conversation, and when outside words are in it', () => {
    const { current, grant } = setup();
    expect(verdictFor(grant, request(current, { private: true }), send('sam@example.com'), { private: true, untrusted: false })).toBe('ask');
    expect(verdictFor(grant, request(current, { untrusted: true }), send('sam@example.com'), { private: false, untrusted: true })).toBe('ask');
  });

  it('asks once the grant is taken back, and while the agent is paused', () => {
    const { current, grant } = setup();
    expect(verdictFor(revokeGrant(grant, NOW + 1), request(current))).toBe('ask');
    expect(verdictFor(grant, request(current, { paused: true }))).toBe('ask');
  });

  it('never lifts a buy, a delete or a share, even with a grant that covers the same person', () => {
    const { current, grant } = setup();
    for (const kind of ['buy', 'delete', 'share'] as const) {
      expect(verdictFor(grant, request(current), send('sam@example.com', { kind }), clean)).toBe('ask');
    }
  });

  it('does not lift a send that a person set to ask, nor a once action', () => {
    const { current, grant } = setup();
    const askRule = [{ id: 'r1', createdAt: 0, scope: { tool: 'mail_send' }, effect: 'ask' as const }];
    expect(decide(send('sam@example.com'), clean, [], askRule, checkGrant(grant, request(current))).verdict).toBe('ask');
    expect(verdictFor(grant, request(current), send('sam@example.com', { once: true }))).toBe('ask');
  });

  it('refuses to make a grant for someone the agent never asked to send to, or above its own limit', () => {
    const current = agent();
    expect(newGrant(current, { id: 'x', tic: 'tic-a', channel: 'email', recipients: ['stranger@example.net'], dailyCap: 1, endsAt: NOW + 1000, now: NOW }).ok).toBe(false);
    expect(newGrant(current, { id: 'x', tic: 'tic-a', channel: 'email', recipients: ['sam@example.com'], dailyCap: DAILY + 1, endsAt: NOW + 1000, now: NOW }).ok).toBe(false);
  });

  it('keeps a log of each send with the text saying whether it can be undone', () => {
    const { grant } = setup();
    const after = recordGrantSend(grant, { now: NOW, dayKey: DAY, recipients: ['sam@example.com'], ref: 'Invoice 42' });
    expect(after.log).toHaveLength(1);
    expect(after.log[0]?.undo).toMatch(/Cannot be unsent/);
    expect(after.days[DAY]).toBe(1);
  });
});
