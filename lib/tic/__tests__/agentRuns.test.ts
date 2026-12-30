/** Scheduled agent runs: what is handled is remembered, a crash never repeats a send, and three failures pause the agent. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blankAgent, type AgentSpec } from '../agents/agentFile';
import { addHandled, handledKeys, withHandled } from '../agents/handled';
import { pauseAgentForFailures } from '../agents/failurePause';
import { putAgent } from '../agents/agentRoutine';
import { loadGrants, newGrant, reserveSend, saveGrants, settleSend } from '../agents/grants';
import { agentTools } from '../tools/agents';
import { listTics, saveTic } from '../store';
import type { ToolContext } from '../tool';

const NOW = Date.now();
const spec = (over: Partial<AgentSpec> = {}): AgentSpec => {
  const { name: _n, ...rest } = blankAgent({ name: 'Chaser', purpose: 'Chases invoices.', instructions: 'Chase unpaid invoices.', tools: ['mail_send'], sendsTo: ['sam@example.com'], starts: ['daily 09:00'], limits: { minutes: 5, steps: 10, sendsPerDay: 1 } });
  return { ...rest, ...over };
};

describe('a scheduled agent run remembers what it handled', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-runs-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('an item marked as handled is given to the next run, and a Tic without an agent is unchanged', async () => {
    const tic = await saveTic({ name: 'Remember', colour: 'blue', about: '' });
    await putAgent(tic.id, { ...spec(), paused: false });
    await addHandled(tic.id, 'INV-42');
    expect(await handledKeys(tic.id)).toContain('INV-42');
    expect(await withHandled(tic.id, 'Chase the invoices.')).toMatch(/Already handled\. .*INV-42/);
    const plain = await saveTic({ name: 'Plain', colour: 'blue', about: '' });
    await addHandled(plain.id, 'INV-99');
    expect(await withHandled(plain.id, 'Hello.')).toBe('Hello.');
  });

  it('the handled_add and handled_list tools write and read the same memory', async () => {
    const tic = await saveTic({ name: 'Tools', colour: 'blue', about: '' });
    const ctx = { ticId: tic.id, via: 'routine', incognito: false } as unknown as ToolContext;
    const tools = agentTools({ ask: async () => '', connected: () => [] });
    await tools.find((t) => t.spec.name === 'handled_add')!.run({ key: 'Sam, invoice 7' }, ctx);
    const listed = await tools.find((t) => t.spec.name === 'handled_list')!.run({}, ctx);
    expect(listed.text).toContain('Sam, invoice 7');
  });

  it('a send reserved before a crash and never settled is remembered, so it is not sent again', async () => {
    const tic = await saveTic({ name: 'Crash', colour: 'blue', about: '', agent: { ...spec(), paused: false } });
    const made = newGrant({ name: tic.name, ...spec() }, { id: 'g1', tic: tic.id, channel: 'email', recipients: ['sam@example.com'], dailyCap: 1, endsAt: NOW + 86_400_000, now: NOW });
    if (!made.ok) throw new Error(made.reason);
    await saveGrants(tic.id, [made.grant]);
    const reserved = await reserveSend(tic.id, 'g1', { agentId: tic.id, fingerprint: made.grant.fingerprint, channel: 'email', recipients: ['sam@example.com'], now: NOW, dayKey: '2027-01-10', private: false, untrusted: false, paused: false, ref: 'Invoice 42' });
    expect(reserved.ok).toBe(true);
    // The app stops here: no settle. The next run must still see the item as handled.
    expect(await handledKeys(tic.id)).toContain('Invoice 42');
    expect(await withHandled(tic.id, 'Chase.')).toMatch(/Invoice 42/);
  });

  it('a send that certainly did not leave is not remembered, so it may be tried again', async () => {
    const tic = await saveTic({ name: 'Unsent', colour: 'blue', about: '', agent: { ...spec(), paused: false } });
    const made = newGrant({ name: tic.name, ...spec() }, { id: 'g1', tic: tic.id, channel: 'email', recipients: ['sam@example.com'], dailyCap: 1, endsAt: NOW + 86_400_000, now: NOW });
    if (!made.ok) throw new Error(made.reason);
    await saveGrants(tic.id, [made.grant]);
    const reserved = await reserveSend(tic.id, 'g1', { agentId: tic.id, fingerprint: made.grant.fingerprint, channel: 'email', recipients: ['sam@example.com'], now: NOW, dayKey: '2027-01-10', private: false, untrusted: false, paused: false, ref: 'Invoice 9' });
    if (!reserved.ok) throw new Error(reserved.why);
    await settleSend(tic.id, 'g1', reserved.reservation, 'not sent');
    expect((await loadGrants(tic.id))[0]!.log.length).toBeGreaterThan(0);
    expect(await handledKeys(tic.id)).not.toContain('Invoice 9');
  });

  it('three failures in a row pause the agent and keep the reason; another routine is left alone', async () => {
    const tic = await saveTic({ name: 'Failing', colour: 'blue', about: '' });
    const saved = await putAgent(tic.id, { ...spec(), paused: false });
    const routineId = saved.agent!.routineIds![0]!;
    expect(await pauseAgentForFailures(tic.id, 'some-other-routine', 'x')).toBe(false);
    expect((await listTics()).find((item) => item.id === tic.id)?.agent?.paused).toBe(false);
    expect(await pauseAgentForFailures(tic.id, routineId, 'The mail server refused the login.')).toBe(true);
    const after = (await listTics()).find((item) => item.id === tic.id)!;
    expect(after.agent?.paused).toBe(true);
    expect(after.agent?.pausedReason).toMatch(/3 failures in a row\. Last reason: The mail server refused the login\./);
  });
});
