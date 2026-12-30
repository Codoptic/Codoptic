/** Changing an agent's servers ends the agreement at the next send: the send asks again, as the screen says. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentTools } from '../tools/agents';
import { blankAgent } from '../agents/agentFile';
import { grantCheckFor } from '../agents/grantRun';
import { inOccurrence } from '../agents/occurrence';
import { setAgentServers } from '../agents/agentActions';
import { saveTic, listTics } from '../store';
import { putAgent, routineIdsOf } from '../agents/agentRoutine';
import type { TicTool, ToolContext } from '../tool';

const ctx = { ticId: 'x', via: 'mac' } as ToolContext;
const clean = { private: false, untrusted: false };
const named = (tools: TicTool[], name: string) => tools.find((tool) => tool.spec.name === name) as TicTool;

describe('an agreement after the agent’s servers change', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-servers-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('asks again at the next send once a server is added', async () => {
    const tic = await saveTic({ name: 'Server check', colour: 'teal', about: 'Checks servers.' });
    const { name: _name, ...spec } = blankAgent({ name: 'Server check', purpose: 'Emails Sam.', instructions: 'Email Sam.', tools: ['gmail_send'], servers: ['invoices'], sendsTo: ['sam@example.com'], limits: { minutes: 10, steps: 20, sendsPerDay: 3 }, starts: ['daily 09:00'] });
    await putAgent(tic.id, { ...spec, paused: true });
    const ROUTINE = routineIdsOf((await listTics()).find((item) => item.id === tic.id)?.agent)[0]!;
    const tools = agentTools({ ask: async () => '', connected: () => ['gmail_send'], now: () => Date.parse('2027-01-10T09:00:00+11:00'), zone: () => 'Australia/Sydney' });
    const input = { name: 'Server check', people: ['sam@example.com'], daily: 1, days: 30 };
    expect((await named(tools, 'agree_agent').run(input, ctx)).failed).toBeUndefined();

    const sendInput = { to: ['sam@example.com'], subject: 'Numbers', body: 'Here.' };
    const before = await inOccurrence(Date.now(), () => grantCheckFor(tic.id, { tool: 'gmail_send', kind: 'send' }, sendInput, clean, 'routine'), ROUTINE);
    expect(before.check).toEqual({ covers: true });

    const changed = await setAgentServers(tic.id, ['invoices', 'calendar'], ['invoices', 'calendar']);
    expect(changed.ok).toBe(true);
    const saved = (await listTics()).find((item) => item.id === tic.id)!;
    expect(saved.agent?.servers).toEqual(['invoices', 'calendar']);

    const after = await inOccurrence(Date.now(), () => grantCheckFor(tic.id, { tool: 'gmail_send', kind: 'send' }, sendInput, clean, 'routine'), ROUTINE);
    expect(after.check).toEqual({ covers: false, why: 'The agent has changed since the agreement, so it needs agreeing again.' });
  });
});
