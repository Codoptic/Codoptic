/** When an agent starts: named days, several days, every N hours, once at a time, and a start the words cannot read is asked. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAgentFile } from '../agents/agentFile';
import { draftAgent, type ModelCall } from '../agents/draft';
import { putAgent, timingsFor } from '../agents/agentRoutine';
import { blankAgent } from '../agents/agentFile';
import { listRoutines } from '../routines';
import { listTics, saveTic } from '../store';

const answer = (value: unknown): ModelCall => async () => JSON.stringify(value);
const base = { name: 'Numbers', purpose: 'Sends the numbers.', instructions: 'Send the numbers.', tools: [], sends_to: [], sends_per_day: 0, examples: [] };

describe('a start becomes the right schedule', () => {
  it('reads a named day, several days, a plain weekly time, every N hours and once at a time', () => {
    expect(timingsFor('weekly fri 17:30')).toEqual([{ kind: 'weekly', day: 5, time: '17:30' }]);
    expect(timingsFor('weekly mon,wed,fri 09:00')).toEqual([
      { kind: 'weekly', day: 1, time: '09:00' },
      { kind: 'weekly', day: 3, time: '09:00' },
      { kind: 'weekly', day: 5, time: '09:00' },
    ]);
    expect(timingsFor('weekly 07:00')).toEqual([{ kind: 'weekly', day: 1, time: '07:00' }]);
    expect(timingsFor('every 4 hours')).toEqual([{ kind: 'every', minutes: 240 }]);
    expect(timingsFor('once 2027-01-15T09:00')).toEqual([{ kind: 'once', at: '2027-01-15T09:00' }]);
  });

  it('a start the grammar cannot read gives no timing, and the file reader refuses it with the list of forms', () => {
    expect(timingsFor('when the sun comes up')).toEqual([]);
    const text = '---\nname: "Numbers"\nversion: 1\npurpose: "Sends"\nmodel: ""\nprivate_on_mac: no\ntools: []\nservers: []\nskills: []\nstarts: ["weekly funday 09:00"]\nreports: "app"\nsends_to: []\nminutes: 5\nsteps: 10\nsends_per_day: 0\nends: ""\n---\n\n## Instructions\n\nSend.\n\n## Examples\n';
    const parsed = parseAgentFile(text);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.reason).toMatch(/every N hours, once YYYY-MM-DDTHH:MM/);
  });

  it('a draft asks when a start cannot be turned into a time, and keeps the readable ones', async () => {
    const draft = await draftAgent('Send the numbers every so often', [], answer({ ...base, starts: ['when the moon is full', 'weekly fri 17:30'] }));
    expect(draft.agent.starts).toEqual(['weekly fri 17:30']);
    expect(draft.questions[0]).toMatch(/When should it run\? I could not turn “when the moon is full”/);
  });
});

describe('an agent keeps one routine per timing', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-starts-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('creates a routine for each timing, removes the surplus when the starts shrink, and removes all when the schedule goes', async () => {
    const tic = await saveTic({ name: 'Starts', colour: 'blue', about: '' });
    const agent = (starts: string[]) => {
      const { name: _n, ...rest } = blankAgent({ name: 'Starts', purpose: 'Sends.', instructions: 'Send.', tools: [], starts });
      return rest;
    };
    await putAgent(tic.id, { ...agent(['weekly mon,wed 09:00']), paused: false });
    expect((await listRoutines(tic.id)).filter((item) => item.title.startsWith('Agent:'))).toHaveLength(2);
    await putAgent(tic.id, { ...agent(['weekly mon 09:00']), paused: false });
    expect((await listRoutines(tic.id)).filter((item) => item.title.startsWith('Agent:'))).toHaveLength(1);
    await putAgent(tic.id, { ...agent(['asked']), paused: false });
    expect((await listRoutines(tic.id)).filter((item) => item.title.startsWith('Agent:'))).toHaveLength(0);
    expect((await listTics()).find((item) => item.id === tic.id)?.agent?.routineIds).toEqual([]);
  });

  it('every few minutes is a start too, never less than the scheduler allows', () => {
    expect(timingsFor('every 15 minutes')).toEqual([{ kind: 'every', minutes: 15 }]);
    expect(timingsFor('every 1 minute')).toEqual([{ kind: 'every', minutes: 5 }]);
  });
});

describe('a schedule named in a change is kept', () => {
  it('reads plain schedule words, and keeps one the model left as asked', async () => {
    const { scheduleFromWords, reviseAgent } = await import('../agents/draft');
    expect(scheduleFromWords('Runs every 5 minutes by itself')).toBe('every 5 minutes');
    expect(scheduleFromWords('every 2 hours')).toBe('every 2 hours');
    expect(scheduleFromWords('each morning at 7:30')).toBe('daily 07:30');
    expect(scheduleFromWords('daily at 7:30')).toBe('daily 07:30');
    const current = { ...(await import('../agents/agentFile')).blankAgent({ name: 'Timer', purpose: 'Notes the time.', instructions: 'Note the time.', tools: [], starts: ['asked'] }) } as never;
    const model = async () => JSON.stringify({ name: 'Timer', purpose: 'Notes the time.', instructions: 'Note the time.', tools: [], starts: ['asked'], sends_to: [], sends_per_day: 0, examples: [] });
    const revised = await reviseAgent(current, 'Run every 5 minutes by itself.', [], model);
    expect('agent' in revised && revised.agent.starts).toEqual(['every 5 minutes']);
  });
});
