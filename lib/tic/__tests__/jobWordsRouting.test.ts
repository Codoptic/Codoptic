// @vitest-environment node
/**
 * Job words are read before the model, so a wrong catch is a wrong answer. Ordinary sentences must reach the model; job
 * questions must be answered by the job words when a job is running.
 */
import { describe, expect, it } from 'vitest';
import { answerJobWords, jobWords } from '../jobWords';
import { registerRestart, startJob, stopJob, waitForJobEnd, recoverJobs, takeJobNotices } from '../jobs';
import { appendEntry } from '../store';
import { useStateDir } from './adversary-harness';

useStateDir();

const ORDINARY = [
  'Can you book a table for two on Friday night?',
  'Arvo mate, what’s the weather like in Bondi?',
  'How’s the car going to the mechanic tomorrow?',
  'What are you going to cook tonight?',
  'Pick up the kids at 3 please',
  'Continue the report draft for the board',
  'Resume my Spotify playlist from Tuesday',
  'Stop sending me those newsletters, they are rubbish',
  'End of the week, what should I prioritise?',
  'Cancel my gym membership before the 30th',
  'remind me to ring mum on sunday',
  'WHAT TIME IS THE MEETING WITH ANDREW',
  'whats the best way to chase an unpaid invoice',
  'Did the electrician ring back about the switchboard?',
  'Please draft a reply to Sarah saying yes to Thursday',
  'Can u check if the tyres need replacing soon',
  'How much is a return flight to Melbourne in July',
  'Add milk and bread to the shopping list',
  'Show me my tasks for today',
  'What jobs do I have on this week at the clinic',
  'How is the dog doing after the vet visit yesterday',
  'Any news from the bank about the loan',
  'Is the bin day Thursday this week?',
  'what do you reckon about the new kitchen layout',
  'Book the 9am appointment with the physio, pls',
  'Tell me a joke about accountants',
  'Who is coming to the BBQ on Saturday',
  'Give me the tax file number form from last year',
  'Summarise the email from Dave about the fence',
  'Turn the heating down to 19 at night',
  'Can we talk about the budget for the renovation',
  'Cancel the Netflix subscription',
  'Stop the car alarm, it keeps going off at night',
  'Stop by the shops on the way home',
  'Ring the council about the footpath, the one out the front',
  'How far is it from here to the airport',
  'What are the opening hours for Bunnings on Sunday',
  'Start a new note about the holiday packing list',
  'Can you keep track of how many km the car has done',
  'Is the report due Friday or Monday next week',
  'What is the rate for casual work at the cafe',
  'We are working on the roof on Monday, can you confirm',
  'Reply to Tom that I am running late by ten minutes',
];

const MUST_ANSWER = [
  'what are you working on',
  'What are you working on?',
  'what are you doing',
  'what are you up to',
  'what’s running',
  'whats running',
  'what jobs are running',
  'any news',
  'Any news?',
  'any update',
  'any progress',
  'how far along is it',
  'How far is it',
  'how is it going',
  'How’s it going?',
  'how is that coming along',
];

// Each of these stops the job, so each gets its own running job.
const MUST_STOP = ['stop the office leases job', 'cancel the office leases task', 'end the office leases one', 'Stop the Office Leases job'];

describe('ordinary sentences reach the model', () => {
  it('none of the 40 ordinary sentences is answered by the job words when nothing is running', async () => {
    expect(ORDINARY.length).toBeGreaterThanOrEqual(40);
    const caught: string[] = [];
    for (const sentence of ORDINARY) {
      const asked = jobWords(sentence);
      if (asked && (await answerJobWords('tic_routing_empty', asked)) !== null) caught.push(sentence);
    }
    expect(caught).toEqual([]);
  });
});

describe('job questions are answered by the job words while a job runs', () => {
  it('answers each of the 20 job questions with the job', async () => {
    const tic = 'tic_routing_active';
    const job = await startJob(tic, { name: 'Office leases', kind: 'research', run: (run) => new Promise((resolve) => run.signal.addEventListener('abort', () => resolve({ state: 'done', summary: 'x' }))) });
    try {
      const missed: string[] = [];
      for (const sentence of MUST_ANSWER) {
        const asked = jobWords(sentence);
        const answer = asked ? await answerJobWords(tic, asked) : null;
        if (answer === null) missed.push(sentence);
      }
      expect(missed).toEqual([]);
    } finally {
      await stopJob(tic, job.id);
      await waitForJobEnd(job.id);
    }
  });
});

describe('a named stop of a running job', () => {
  it('stops the job each of the four phrasings names', async () => {
    const tic = 'tic_routing_stop';
    for (const sentence of MUST_STOP) {
      const job = await startJob(tic, { name: 'Office leases', kind: 'research', run: (run) => new Promise((resolve) => run.signal.addEventListener('abort', () => resolve({ state: 'done', summary: 'x' }))) });
      const answer = await answerJobWords(tic, jobWords(sentence)!);
      await waitForJobEnd(job.id);
      expect(answer, sentence).toContain('Stopped Office leases');
    }
  });
});

describe('no match falls through to Tic', () => {
  it('a news or progress question with nothing running reaches the model', async () => {
    for (const sentence of ['any news', 'how is it going', 'what are you up to']) {
      expect(await answerJobWords('tic_routing_empty', jobWords(sentence)!)).toBeNull();
    }
  });

  it('a to-do or subscription "cancel" with no job of that name reaches the model, even with jobs running', async () => {
    const tic = 'tic_routing_cancel';
    const job = await startJob(tic, { name: 'Office leases', kind: 'research', run: (run) => new Promise((resolve) => run.signal.addEventListener('abort', () => resolve({ state: 'done', summary: 'x' }))) });
    try {
      expect(await answerJobWords(tic, jobWords('cancel my dentist task')!)).toBeNull();
      const netflix = jobWords('Cancel the Netflix subscription');
      expect(netflix === null || (await answerJobWords(tic, netflix)) === null).toBe(true);
      // A named job that is clearly a job, with no match, is still said plainly.
      expect(await answerJobWords(tic, jobWords('stop the newsletter job')!)).toContain('I cannot see a job called “newsletter”');
    } finally {
      await stopJob(tic, job.id);
      await waitForJobEnd(job.id);
    }
  });
});

describe('a bare continue', () => {
  it('starts the one lost job only when its restart notice was the last thing Tic said in that chat', async () => {
    const tic = 'tic_routing_continue';
    registerRestart('task', async (_ticId, job) => job);
    const { writeFile, mkdir } = await import('node:fs/promises');
    const path = await import('node:path');
    const { ticFolder } = await import('../store');
    await mkdir(ticFolder(tic), { recursive: true });
    const running = { id: 'job_old', name: 'Office leases', kind: 'task', state: 'running', progress: 'Read two sources.', safe: true, request: 'Office leases', channel: { channel: 'slack', target: 'D1' }, startedAt: 1, updatedAt: 2, trail: [] };
    await writeFile(path.join(ticFolder(tic), 'jobs.json'), JSON.stringify({ jobs: [running] }));
    // The restart has happened but the chat has not been told: a bare continue is not taken.
    await recoverJobs(tic);
    expect(await answerJobWords(tic, jobWords('continue')!)).toBeNull();
    // Told in the chat, with nothing said since: a bare continue starts it.
    await takeJobNotices(tic, 'slack');
    const started = await answerJobWords(tic, jobWords('continue')!);
    expect(started).toContain('Started “Office leases” again');
    // Tic said something after the notice: a later bare continue is no longer about that job.
    const other = 'tic_routing_continue_late';
    await mkdir(ticFolder(other), { recursive: true });
    await writeFile(path.join(ticFolder(other), 'jobs.json'), JSON.stringify({ jobs: [{ ...running, id: 'job_late', state: 'lost', noticedAt: Date.now() - 60_000 }] }));
    await appendEntry(other, { role: 'tic', text: 'Here is the weather.', via: 'mac' });
    expect(await answerJobWords(other, jobWords('continue')!)).toBeNull();
  });
});
