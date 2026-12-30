import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blankAgent, type AgentSpec } from '../agents/agentFile';
import { dropAgent, putAgent, timingFor } from '../agents/agentRoutine';
import { listRoutines } from '../routines';
import { listTics, saveTic } from '../store';

const spec = (over: Partial<AgentSpec & { paused: boolean }> = {}): AgentSpec & { paused?: boolean } => {
  const { name: _n, ...rest } = blankAgent({ name: 'x', purpose: 'Send the weekly numbers', instructions: 'Send the weekly numbers to the two people.', tools: ['gmail_send'], sendsTo: ['sam@example.com'], limits: { minutes: 5, steps: 10, sendsPerDay: 1 } });
  return { ...rest, ...over };
};

describe('an agent keeps its routine in step', () => {
  let folder = '';
  let ticId = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-routine-'));
    process.env.CODOPTIC_STATE_DIR = folder;
    ticId = (await saveTic({ name: 'Weekly numbers', colour: 'teal', about: '' })).id;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('maps starts to routine timings', () => {
    expect(timingFor('daily 09:00')).toEqual({ kind: 'daily', time: '09:00' });
    expect(timingFor('weekdays 08:30')).toEqual({ kind: 'weekdays', time: '08:30' });
    expect(timingFor('weekly 07:00')).toEqual({ kind: 'weekly', day: 1, time: '07:00' });
    expect(timingFor('asked')).toBeNull();
  });

  it('creates a routine when saved with a schedule, updates the same one on change, and pauses it', async () => {
    await putAgent(ticId, spec({ starts: ['daily 09:00'] }));
    const first = (await listRoutines(ticId)).filter((item) => item.title.startsWith('Agent:'));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ enabled: true, timing: { kind: 'daily', time: '09:00' } });
    const id = first[0]!.id;
    await putAgent(ticId, spec({ starts: ['weekdays 08:30'], privateOnMac: true, instructions: 'New words.' }));
    const changed = (await listRoutines(ticId)).filter((item) => item.title.startsWith('Agent:'));
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ id, timing: { kind: 'weekdays', time: '08:30' }, private: true, instruction: 'New words.' });
    await putAgent(ticId, spec({ starts: ['weekdays 08:30'], privateOnMac: true, instructions: 'New words.', paused: true }));
    expect((await listRoutines(ticId)).find((item) => item.id === id)?.enabled).toBe(false);
  });

  it('removes its routine when the schedule is taken away, and when the agent is dropped', async () => {
    await putAgent(ticId, spec({ starts: ['asked'] }));
    expect((await listRoutines(ticId)).some((item) => item.title.startsWith('Agent:'))).toBe(false);
    await putAgent(ticId, spec({ starts: ['daily 10:00'] }));
    expect((await listRoutines(ticId)).some((item) => item.title.startsWith('Agent:'))).toBe(true);
    await dropAgent(ticId);
    expect((await listRoutines(ticId)).some((item) => item.title.startsWith('Agent:'))).toBe(false);
    expect((await listTics()).find((item) => item.id === ticId)?.agent).toBeUndefined();
  });
});
