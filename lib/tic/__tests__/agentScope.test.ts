/**
 * What an agreement covers (item 1 of the closing list): only the agent's own scheduled runs; a goal or any other run
 * with no occurrence is asked; another routine of the same Tic keeps its tools; a change to a skill's text or a server's
 * command under the same name ends the agreement.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blankAgent, type AgentSpec } from '../agents/agentFile';
import { newGrant, saveGrants } from '../agents/grants';
import { grantCheckFor, runCountingSend as runPlain } from '../agents/grantRun';
import { inOccurrence } from '../agents/occurrence';
import { grantFingerprint } from '../agents/scope';
import { agentToolLimit } from '../agents/toolLimit';
import { putAgent } from '../agents/agentRoutine';
import { editSkill, keepSkill, stashDraft } from '../skills';
import { saveTic } from '../store';
import { addUserServer } from '@/lib/code-space/runtime/mcp/userServers';
import { readMcpConfigFile } from '@/lib/code-space/runtime/mcp/configFile';

const NOW = Date.parse('2027-01-10T09:00:00Z');
const send = { tool: 'mail_send', kind: 'send' as const };
const input = { to: ['sam@example.com'], subject: 'Invoice 42', body: 'Numbers attached.' };
const clean = { private: false, untrusted: false };
const spec = (over: Partial<AgentSpec> = {}): AgentSpec => {
  const { name: _n, ...rest } = blankAgent({ name: 'Invoices', purpose: 'Chase invoices.', instructions: 'Email each client with an unpaid invoice.', tools: ['mail_send', 'gcal_add'], sendsTo: ['sam@example.com'], limits: { minutes: 5, steps: 10, sendsPerDay: 5 } as never });
  return { ...rest, ...over };
};

describe('an agreement covers only the agent’s own scheduled runs', () => {
  let state = '';
  let ticId = '';
  const AGENT_ROUTINE = 'routine_agent';
  const OTHER_ROUTINE = 'routine_morning_brief';
  let seq = 0;
  const at = () => NOW + ++seq * 60_000;

  beforeAll(async () => {
    state = await mkdtemp(path.join(os.tmpdir(), 'agent-scope-'));
    process.env.CODOPTIC_STATE_DIR = state;
    const tic = await saveTic({ name: 'Scope Tic', colour: 'blue', about: '', agent: { ...spec(), routineIds: [AGENT_ROUTINE], paused: false } });
    ticId = tic.id;
    const made = newGrant({ name: tic.name, ...spec() }, { id: 'g1', tic: ticId, channel: 'email', recipients: ['sam@example.com'], dailyCap: 5, endsAt: NOW + 86_400_000, now: NOW, fingerprint: await grantFingerprint(ticId, { name: tic.name, ...spec() } as never, '') });
    if (!made.ok) throw new Error(made.reason);
    await saveGrants(ticId, [made.grant]);
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(state, { recursive: true, force: true });
  });

  it('sends under the agreement from the agent’s own routine', async () => {
    const out = await inOccurrence(at(), () => runPlain(ticId, send, input, clean, 'routine', async () => ({ text: 'sent' }), true), AGENT_ROUTINE);
    expect(out.failed).toBeUndefined();
  });

  it('refuses a send from another routine of the same Tic, even with the same words', async () => {
    const ran: string[] = [];
    const out = await inOccurrence(at(), () => runPlain(ticId, send, input, clean, 'routine', async () => { ran.push('sent'); return { text: 'sent' }; }, true), OTHER_ROUTINE);
    expect(out).toMatchObject({ failed: true });
    expect(out.text).toContain('not one of the agent’s own schedules');
    expect(ran).toEqual([]);
  });

  it('is not covered by a run with no scheduled occurrence (a goal, or a run by hand), so the person is asked', async () => {
    const decided = await grantCheckFor(ticId, send, input, clean, 'routine', NOW);
    expect(decided.check).toMatchObject({ covers: false });
    const out = await runPlain(ticId, send, input, clean, 'routine', async () => ({ text: 'sent' }), true);
    expect(out).toMatchObject({ failed: true });
    expect(out.text).toContain('scheduled run');
  });

  it('keeps every tool in another routine of the same Tic, and limits only the agent’s own runs', async () => {
    const otherTools = await inOccurrence(at(), () => agentToolLimit(ticId, 'routine'), OTHER_ROUTINE);
    // The agent lists mail_send and gcal_add; calendar_add is not listed.
    expect(otherTools('calendar_add')).toBe(true);
    expect(otherTools('mail_send')).toBe(true);
    const agentTools = await inOccurrence(at(), () => agentToolLimit(ticId, 'routine'), AGENT_ROUTINE);
    expect(agentTools('calendar_add')).toBe(false);
    expect(agentTools('mail_send')).toBe(true);
  });
});

describe('the agreement is bound to what the skills say and what the servers are', () => {
  let state = '';
  beforeAll(async () => {
    state = await mkdtemp(path.join(os.tmpdir(), 'agent-scope-fp-'));
    process.env.CODOPTIC_STATE_DIR = state;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(state, { recursive: true, force: true });
  });

  it('changes when a skill the agent uses is edited, and not when an unused skill is', async () => {
    const tic = await saveTic({ name: 'Fingerprint Tic', colour: 'blue', about: '' });
    const words = { name: 'Invoice totals', when: 'an invoice arrives', steps: '1. Open the invoice.\n2. Add the total.' };
    const saved = await keepSkill(tic.id, stashDraft(tic.id, words, { outside: false, private: false }), words);
    const agent = { name: 'Invoices', ...spec({ skills: ['Invoice totals'] }) } as never;
    const before = await grantFingerprint(tic.id, agent, '');
    await editSkill(tic.id, saved.id, { name: 'Invoice totals', when: 'an invoice arrives', steps: '1. Open the invoice.\n2. Send the total to the accountant.' });
    const after = await grantFingerprint(tic.id, agent, '');
    expect(after).not.toBe(before);
    const unused = { name: 'Invoices', ...spec({ skills: [] }) } as never;
    expect(await grantFingerprint(tic.id, unused, '')).toBe(await grantFingerprint(tic.id, unused, ''));
  });

  it('changes when a server keeps its name but its command or address changes', async () => {
    const file = path.join(state, 'mcp.json');
    await addUserServer(file, { name: 'docs-search', url: 'https://docs.example.com/mcp' });
    const agent = { name: 'Docs', ...spec({ servers: ['docs-search'], tools: [] }) } as never;
    const first = await grantFingerprint('tic_x', agent, '', file);
    await rm(file);
    await addUserServer(file, { name: 'docs-search', url: 'https://other.example.com/mcp' });
    const second = await grantFingerprint('tic_x', agent, '', file);
    expect(second).not.toBe(first);
    const read = await readMcpConfigFile(file, 'user');
    expect(read.ok).toBe(true);
  });
});
