/** Plain words on the screen, and putting an earlier version back. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blankAgent, type AgentSpec } from '../agents/agentFile';
import { restoreAgentVersion } from '../agents/agentActions';
import { keepVersion, readVersion } from '../agents/agentStore';
import { putAgent } from '../agents/agentRoutine';
import { describeAgent } from '../agents/shareAgent';
import { clockWords, neverSentence, startWords, toolWords } from '../agents/words';
import { listTics, saveTic } from '../store';

describe('plain words', () => {
  it('names a tool the way a person would, never by its code name', () => {
    expect(toolWords('gmail_send')).toBe('Send email with Gmail');
    expect(toolWords('some.custom_tool')).toBe('Some custom tool');
  });

  it('says a time and a day the way people say them', () => {
    expect(startWords('weekly 09:00')).toBe('Mondays at 9:00 am');
    expect(startWords('weekly mon,wed 17:30')).toBe('Mondays and Wednesdays at 5:30 pm');
    expect(startWords('daily 07:30')).toBe('Every day at 7:30 am');
    expect(startWords('weekdays 08:30')).toBe('Weekdays at 8:30 am');
    expect(startWords('every 4 hours')).toBe('Every 4 hours');
    expect(startWords('once 2027-01-15T09:00')).toBe('Once on 15 January 2027 at 9:00 am');
    expect(clockWords('00:05')).toBe('12:05 am');
  });

  it('uses capitals only at the start of the never-sentence', () => {
    expect(neverSentence(['Buys anything or spends money', 'Deletes things for good'])).toBe('Never buys anything or spends money, deletes things for good.');
  });

  it('the summary speaks in plain words for tools and times', () => {
    const agent = blankAgent({ name: 'Mail', purpose: 'Sends mail.', instructions: 'Send.', tools: ['gmail_send'], starts: ['weekly fri 17:30'], sendsTo: ['sam@example.com'], limits: { minutes: 5, steps: 10, sendsPerDay: 1 } });
    const summary = describeAgent(agent, ['gmail_send']);
    expect(summary.touches).toContain('Can use: Send email with Gmail');
    expect(summary.when).toBe('Fridays at 5:30 pm');
    expect(JSON.stringify(summary)).not.toMatch(/gmail_send|weekly|mon,/);
  });
});

describe('putting an earlier version back', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-words-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('restores the earlier instructions, keeps the current version, and starts paused', async () => {
    const tic = await saveTic({ name: 'Versions', colour: 'blue', about: '' });
    const v1: AgentSpec = { ...blankAgent({ name: 'Versions', purpose: 'First purpose.', instructions: 'Old steps.', tools: [], starts: ['asked'] }), version: 1 } as AgentSpec;
    const { name: _n, ...rest1 } = blankAgent({ name: 'Versions', purpose: 'First purpose.', instructions: 'Old steps.', tools: [], starts: ['asked'] });
    await keepVersion(tic.id, { name: 'Versions', ...rest1, version: 1 } as never);
    expect(v1.version).toBe(1);
    const { name: _m, ...rest2 } = blankAgent({ name: 'Versions', purpose: 'Second purpose.', instructions: 'New steps.', tools: [], starts: ['asked'] });
    await putAgent(tic.id, { ...rest2, version: 2, paused: false } as AgentSpec & { paused?: boolean });
    const result = await restoreAgentVersion(tic.id, 1);
    expect(result).toEqual({ ok: true });
    const after = (await listTics()).find((item) => item.id === tic.id)!;
    expect(after.agent?.instructions).toBe('Old steps.');
    expect(after.agent?.paused).toBe(true);
    expect(after.agent?.version).toBe(3);
    expect((await readVersion(tic.id, 'Versions', 2))?.instructions).toBe('New steps.');
  });

  it('refuses a version that is not kept', async () => {
    const tic = await saveTic({ name: 'Gone', colour: 'blue', about: '' });
    const { name: _n, ...rest } = blankAgent({ name: 'Gone', purpose: 'Only.', instructions: 'Only.', tools: [], starts: ['asked'] });
    await putAgent(tic.id, { ...rest, paused: false } as AgentSpec & { paused?: boolean });
    expect((await restoreAgentVersion(tic.id, 9)).ok).toBe(false);
  });
});
