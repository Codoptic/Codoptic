/**
 * The schedule is read from the person's own words in code (item 6 of the closing list), with typos, Australian day-month
 * order and "each morning". Each case is a way a person might say it; the start is what the agent file stores.
 */
import { describe, expect, it } from 'vitest';
import { readSchedule } from '../agents/scheduleWords';

const NOW = new Date(2027, 0, 10, 9, 0); // 10 January 2027, 9 am, local

const CASES: Array<[string, string | null]> = [
  // Minutes and hours
  ['Write a note every 5 minutes', 'every 5 minutes'],
  ['check it every 10 mins', 'every 10 minutes'],
  ['every 15 minute please', 'every 15 minutes'],
  ['run it everry 20 minuts', 'every 20 minutes'],
  ['evry 30 mins', 'every 30 minutes'],
  ['every 2 hours', 'every 2 hours'],
  ['every 3 hrs', 'every 3 hours'],
  ['every hour', 'every 1 hours'],
  ['hourly', 'every 1 hours'],
  ['eve 4 hours', null],
  // Every day, with and without a time
  ['send it every day at 7:30', 'daily 07:30'],
  ['each day at 6pm', 'daily 18:00'],
  ['every day at 9.15am', 'daily 09:15'],
  ['evry day at 8 am', 'daily 08:00'],
  ['each morning', 'daily 07:00'],
  ['every morning at 6:45', 'daily 06:45'],
  ['each evening', 'daily 18:00'],
  ['every night at 9pm', 'daily 21:00'],
  ['daily at 21:30', 'daily 21:30'],
  ['dayly at 7am', 'daily 07:00'],
  // Weekdays
  ['weekdays at 8:30', 'weekdays 08:30'],
  ['every weekday at 8:30am', 'weekdays 08:30'],
  ['on week days at 4pm', 'weekdays 16:00'],
  ['Mon to Fri at 9am', 'weekdays 09:00'],
  // Weekly on named days
  ['every monday at 9am', 'weekly mon 09:00'],
  ['each Mon and Wed at 9:30', 'weekly mon,wed 09:30'],
  ['weekly on tues, thurs at 2pm', 'weekly tue,thu 14:00'],
  ['every fri at 17:30', 'weekly fri 17:30'],
  ['wekly on mondys at 9', 'weekly mon 09:00'],
  ['on weds at 10am', 'weekly wed 10:00'],
  // Once, Australian day-month order
  ['once on 3/2 at 10am', 'once 2027-02-03T10:00'],
  ['on 25/12 at 9:15 am', 'once 2027-12-25T09:15'],
  ['on 3 Feb at 10am', 'once 2027-02-03T10:00'],
  ['once on the 5th of March at 2pm', 'once 2027-03-05T14:00'],
  // Nothing named, or not a schedule
  ['keep it simple and do not send anything', null],
  ['whenever I ask', null],
  ['daily', null],
  ['every 2 minutes', 'every 5 minutes'],
];

describe('the schedule the person says is read in code', () => {
  it.each(CASES)('%s', (text, expected) => {
    const found = readSchedule(text, NOW);
    expect(found?.start ?? null).toBe(expected);
  });

  it('says the schedule in one plain line the person can confirm', () => {
    expect(readSchedule('every day at 7:30', NOW)?.words).toBe('Every day at 7:30 am');
    expect(readSchedule('each morning', NOW)?.words).toBe('Every day at 7:00 am (the default morning time; say another time if you want one)');
    expect(readSchedule('every 2 minutes', NOW)?.words).toMatch(/^Every 5 minutes \(the shortest the scheduler runs\)/);
  });

  it('a day-month date with no year is the next time it comes, and a date that has passed rolls to next year', () => {
    expect(readSchedule('once on 3/2 at 10am', NOW)?.start).toBe('once 2027-02-03T10:00');
    expect(readSchedule('once on 3/1 at 10am', NOW)?.start).toBe('once 2028-01-03T10:00');
  });
});

describe('the draft keeps the schedule the words name, whatever the model answered', () => {
  it('a model that leaves the schedule as “asked” does not lose one the person said', async () => {
    const { draftAgent } = await import('../agents/draft');
    const model = async () => JSON.stringify({ name: 'Note', purpose: 'Writes a note.', instructions: 'Write one short note.', tools: [], starts: ['asked'], sends_to: [], sends_per_day: 0, examples: [] });
    const draft = await draftAgent('Write a note every 5 minutes by itself', [], model);
    expect(draft.agent.starts).toEqual(['every 5 minutes']);
    const plain = await draftAgent('Keep a note of the weather when I ask', [], model);
    expect(plain.agent.starts).toEqual(['asked']);
  });
});

describe('the schedule is taken from the person’s own recent messages', () => {
  it('a “yes” to an approval is passed over for the message that named the schedule; a message with none gives none', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises');
    const os = (await import('node:os')).default;
    const path = (await import('node:path')).default;
    const folder = await mkdtemp(path.join(os.tmpdir(), 'schedule-said-'));
    process.env.CODOPTIC_STATE_DIR = folder;
    try {
      const { saveTic, appendEntry } = await import('../store');
      const { personsSchedule } = await import('../tools/agents');
      const tic = await saveTic({ name: 'Said', colour: 'blue', about: '' });
      await appendEntry(tic.id, { role: 'you', text: 'Make an agent that writes a note every 5 minutes.' });
      await appendEntry(tic.id, { role: 'tic', text: 'Shall I make it?' });
      await appendEntry(tic.id, { role: 'you', text: 'yes' });
      expect(await personsSchedule(tic.id)).toEqual({ start: 'every 5 minutes' });
      const other = await saveTic({ name: 'Said two', colour: 'blue', about: '' });
      await appendEntry(other.id, { role: 'you', text: 'Make a note for me to read.' });
      expect(await personsSchedule(other.id)).toBeNull();
    } finally {
      delete process.env.CODOPTIC_STATE_DIR;
      await rm(folder, { recursive: true, force: true });
    }
  });
});
