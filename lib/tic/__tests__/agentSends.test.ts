import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blankAgent, type AgentSpec } from '../agents/agentFile';
import { loadGrants, newGrant, reserveSend, revokeGrant, saveGrants, type Grant } from '../agents/grants';
import { dayKeyOf, runCountingSend as runLiftedOrPlain } from '../agents/grantRun';
import { inOccurrence } from '../agents/occurrence';
import { GRANTABLE_SEND_TOOLS, grantableSend, personAddress, REVIEWED_SEND_SOURCES } from '../agents/sendScope';
import { saveTic } from '../store';

const NOW = Date.parse('2027-01-10T09:00:00Z');
const ticFolder = path.join(os.tmpdir(), 'unused');
const send = { tool: 'mail_send', kind: 'send' as const };
// These tests are sends that a grant lifted from its question, so each one is counted. A send the person approved is tested in agentLifted.test.ts.
// Each call is its own scheduled occurrence, so the same send in another call is a new send, as on the next day's run.
let occurrenceSeq = 0;
const runCountingSend = (ticId: string, action: typeof send, input: Record<string, unknown>, facts: { private: boolean; untrusted: boolean }, via: string, run: () => Promise<import('../tool').ToolOutcome>) =>
  inOccurrence(1_000_000 + ++occurrenceSeq, () => runLiftedOrPlain(ticId, action, input, facts, via, run, true), 'routine_test');
const clean = { private: false, untrusted: false };
const ok = (text = 'sent') => async () => ({ text });
const spec = (over: Partial<AgentSpec> = {}): AgentSpec => {
  const { name: _name, ...rest } = blankAgent({ name: 'Invoices', purpose: 'Chase invoices', instructions: 'Email each client with an unpaid invoice.', tools: ['mail_send'], sendsTo: ['sam@example.com'], limits: { minutes: 5, steps: 10, sendsPerDay: 1 } });
  return { ...rest, ...over };
};

describe('which sends a grant may ever cover', () => {
  it('covers an email to a named person and nothing wider', () => {
    expect(grantableSend(send, { to: ['sam@example.com'] }, ticFolder)).toEqual({ ok: true });
  });

  it('refuses calendar invitations, public posts, copies, groups, attachments from outside Tic’s folder, messages to the person, and one-time actions', () => {
    const cases: Array<[string, Record<string, unknown>, Partial<typeof send & { toOwner: boolean; once: boolean }>]> = [
      ['gcal_add', { guests: ['sam@example.com'] }, { tool: 'gcal_add' }],
      ['calendar_add', { invitees: ['sam@example.com'] }, { tool: 'calendar_add' }],
      ['post_public', { to: ['world@example.com'] }, { tool: 'post_public', kind: 'share' as never }],
      ['mail_send', { to: ['sam@example.com'], cc: ['boss@example.com'] }, {}],
      ['mail_send', { to: ['team@example.com'] }, {}],
      ['mail_send', { to: ['accounts@example.com'] }, {}],
      ['mail_send', { to: ['sam@example.com'], attachments: ['/Users/someone/Documents/secret.pdf'] }, {}],
      ['mail_send', { to: ['me@example.com'] }, { toOwner: true }],
      ['mail_send', { to: ['sam@example.com'] }, { once: true }],
      ['browser_press', { to: ['sam@example.com'] }, { tool: 'browser_press' }],
    ];
    for (const [tool, input, over] of cases) {
      const verdict = grantableSend({ tool: tool as string, kind: (over.kind ?? 'send') as 'send', toOwner: over.toOwner, once: over.once }, input, ticFolder);
      expect(verdict.ok, `${tool} ${JSON.stringify(input)}`).toBe(false);
    }
  });

  it('refuses every attachment in an agreed send: no send tool takes one yet, and the Tic folder holds the conversation and settings', () => {
    const folder = path.join(os.tmpdir(), 'tic-folder-x');
    // Inside the Tic folder, in its staging folder, and outside it: all refused, because nothing can be agreed for a file.
    expect(grantableSend(send, { to: ['sam@example.com'], attachments: [path.join(folder, 'invoice.pdf')] }, folder).ok).toBe(false);
    expect(grantableSend(send, { to: ['sam@example.com'], attachments: [path.join(folder, 'attachments', 'staged', 'x', 'invoice.pdf')] }, folder).ok).toBe(false);
    expect(grantableSend(send, { to: ['sam@example.com'], attachments: [path.join(folder, '..', 'other.pdf')] }, folder).ok).toBe(false);
    expect(grantableSend(send, { to: ['sam@example.com'], attachments: [] }, folder)).toEqual({ ok: true });
  });

  it('knows a person from a group address', () => {
    expect(personAddress('sam@example.com')).toBe(true);
    expect(personAddress('sales-team@example.com')).toBe(false);
    expect(personAddress('all@example.com')).toBe(false);
  });

  it('lists the only grantable tools, and every file that sets kind send is reviewed by hand', async () => {
    expect([...GRANTABLE_SEND_TOOLS].sort()).toEqual(['gmail_send', 'mail_send']);
    const root = process.cwd();
    const found: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== '__tests__' && entry.name !== 'agents') await walk(full); continue; }
        if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) continue;
        if (/kind: 'send'/.test(await readFile(full, 'utf8'))) found.push(path.relative(root, full));
      }
    };
    await walk(path.join(root, 'lib', 'tic'));
    expect(found.sort()).toEqual(Object.keys(REVIEWED_SEND_SOURCES).sort());
  });
});

describe('a counted send', () => {
  let state = '';
  let ticId = '';
  beforeAll(async () => {
    state = await mkdtemp(path.join(os.tmpdir(), 'agent-sends-'));
    process.env.CODOPTIC_STATE_DIR = state;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(state, { recursive: true, force: true });
  });

  async function agentWithGrant(over: Partial<AgentSpec> = {}, dailyCap = 1): Promise<Grant> {
    const tic = await saveTic({ name: `Invoices ${Math.random().toString(36).slice(2, 7)}`, colour: 'blue', about: '', agent: { ...spec(over), routineIds: ['routine_test'], paused: false } });
    ticId = tic.id;
    const made = newGrant({ name: tic.name, ...spec(over) }, { id: 'g1', tic: ticId, channel: 'email', recipients: ['sam@example.com'], dailyCap, endsAt: NOW + 86_400_000, now: NOW });
    if (!made.ok) throw new Error(made.reason);
    await saveGrants(ticId, [made.grant]);
    return made.grant;
  }

  const input = { to: ['sam@example.com'], subject: 'Invoice 42' };
  const day = dayKeyOf(Date.now());

  it('lets two sends at the last place only one go', async () => {
    await agentWithGrant();
    const runs: string[] = [];
    const [a, b] = await Promise.all([
      runCountingSend(ticId, send, input, clean, 'routine', async () => { runs.push('a'); return { text: 'a sent' }; }),
      runCountingSend(ticId, send, input, clean, 'routine', async () => { runs.push('b'); return { text: 'b sent' }; }),
    ]);
    expect([a.failed, b.failed].filter(Boolean)).toHaveLength(1);
    expect(runs).toHaveLength(1);
    const grants = await loadGrants(ticId);
    expect(grants[0]?.days[day]).toBe(1);
  });

  it('keeps the count when the app stops between saving the reservation and the send', async () => {
    await agentWithGrant();
    const grants = await loadGrants(ticId);
    const reserved = await reserveSend(ticId, 'g1', { agentId: ticId, fingerprint: grants[0]!.fingerprint, channel: 'email', recipients: ['sam@example.com'], now: NOW, dayKey: day, private: false, untrusted: false, paused: false, ref: 'x' });
    expect(reserved.ok).toBe(true);
    // The process stops here: nothing settles. A new run finds the count already used.
    const after = await runCountingSend(ticId, send, input, clean, 'routine', ok());
    expect(after).toMatchObject({ failed: true, text: expect.stringContaining('daily count') });
  });

  it('gives the count back only when the send certainly did not leave', async () => {
    await agentWithGrant();
    const refused = await runCountingSend(ticId, send, input, clean, 'routine', async () => ({ text: 'refused before connecting', failed: true, notSent: true })).catch((error: Error) => error);
    expect(refused).toMatchObject({ failed: true });
    const next = await runCountingSend(ticId, send, input, clean, 'routine', ok());
    expect(next.failed).toBeUndefined();
  });

  it('keeps the count when unsure, such as an error after the send may have gone', async () => {
    await agentWithGrant();
    const unsure = await runCountingSend(ticId, send, input, clean, 'routine', async () => { throw new Error('connection dropped'); }).catch((error: Error) => error);
    expect(unsure).toBeInstanceOf(Error);
    const next = await runCountingSend(ticId, send, input, clean, 'routine', ok());
    expect(next).toMatchObject({ failed: true });
  });

  it('refuses when the agent is paused, the grant is taken back, the send is not from its own schedule, or the agent changed', async () => {
    const grant = await agentWithGrant();
    await saveGrants(ticId, [revokeGrant(grant, NOW + 1)]);
    expect(await runCountingSend(ticId, send, input, clean, 'routine', ok())).toMatchObject({ failed: true });
    await saveGrants(ticId, [grant]);
    expect(await runCountingSend(ticId, send, input, clean, 'chat', ok())).toMatchObject({ failed: true, text: expect.stringContaining('own schedule') });
    expect(await runCountingSend(ticId, send, { to: ['other@example.com'] }, clean, 'routine', ok())).toMatchObject({ failed: true });
    const tic = (await import('../store')).listTics;
    const current = (await tic()).find((item) => item.id === ticId)!;
    await saveTic({ ...current, agent: { ...current.agent!, paused: true } });
    expect(await runCountingSend(ticId, send, input, clean, 'routine', ok())).toMatchObject({ failed: true, text: expect.stringContaining('paused') });
    await saveTic({ ...current, agent: { ...current.agent!, paused: false, instructions: 'A different job now.' } });
    expect(await runCountingSend(ticId, send, input, clean, 'routine', ok())).toMatchObject({ failed: true, text: expect.stringContaining('changed') });
  });

  it('a Tic without an agent sends as before', async () => {
    const tic = await saveTic({ name: `Plain ${Math.random().toString(36).slice(2, 6)}`, colour: 'blue', about: '' });
    const outcome = await runCountingSend(tic.id, send, input, clean, 'chat', ok('plain'));
    expect(outcome).toEqual({ text: 'plain' });
  });
});
