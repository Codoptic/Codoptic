/** Jobs: long work that runs beside the chat, with a short name, progress, a trail, holds on the browser, stop and restart. */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendTrail, jobNamed, listJobs, readTrail, recoverJobs, shortName, startJob, stopJob, waitForJobs } from '../jobs';
import { registerChannelSender } from '../channelReplies';
import { ticFolder } from '../store';
import { useStateDir } from './adversary-harness';

const TIC = 'tic_test';
useStateDir();

async function until(check: () => boolean | Promise<boolean>, ms = 5_000, label = 'wait'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting: ${label}`);
}

/** A job whose run waits for the test to let it finish. */
function gated(): { run: Parameters<typeof startJob>[1]['run']; finish: () => void } {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  return {
    finish: () => finish(),
    run: async (run) => {
      await gate;
      return { state: run.signal.aborted ? 'failed' : 'done', summary: 'Finished.' };
    },
  };
}

describe('starting a job', () => {
  it('returns at once, runs beside the chat, and is listed with its short name and state', async () => {
    const work = gated();
    const job = await startJob(TIC, { name: 'EV battery recycling', kind: 'research', run: work.run });
    expect(job.state).toBe('running');
    expect((await listJobs(TIC)).map((item) => [item.name, item.state])).toEqual([['EV battery recycling', 'running']]);
    work.finish();
    await waitForJobs(TIC);
    expect((await listJobs(TIC))[0]).toMatchObject({ state: 'done', summary: 'Finished.' });
  });

  it('keeps the progress line and a trail of steps on the job record', async () => {
    let seen: string | undefined;
    await startJob(TIC, {
      name: 'Check the supplier site', kind: 'browser', holds: 'browser',
      run: async (run) => {
        await run.progress('Reading page 2 of 3');
        await appendTrail(TIC, (await listJobs(TIC))[0]!.id, { page: 'supplier.example/prices', did: 'opened the price list', changed: false, next: 'open the next page' });
        seen = (await listJobs(TIC))[0]!.progress;
        return { state: 'done', summary: 'Prices checked.' };
      },
    });
    await waitForJobs(TIC);
    expect(seen).toBe('Reading page 2 of 3');
    const [job] = await listJobs(TIC);
    expect(job!.trail).toEqual([expect.objectContaining({ page: 'supplier.example/prices', did: 'opened the price list', changed: false, next: 'open the next page' })]);
    expect(typeof job!.trail[0]!.at).toBe('number');
    expect(await readTrail(TIC, job!.id)).toEqual(job!.trail);
  });
});

describe('one job at a time per browser, screen or file', () => {
  it('makes the second job wait and says why, then runs it when the first is done', async () => {
    const first = gated();
    const order: string[] = [];
    await startJob(TIC, { name: 'Supplier prices', kind: 'browser', holds: 'browser', run: async (run) => { order.push('first'); return first.run(run); } });
    const second = await startJob(TIC, { name: 'Bank statement', kind: 'browser', holds: 'browser', run: async () => { order.push('second'); return { state: 'done', summary: 'Got it.' }; } });
    expect(second.state).toBe('waiting');
    const waiting = (await listJobs(TIC)).find((item) => item.name === 'Bank statement');
    expect(waiting?.progress).toBe('Waiting: “Supplier prices” is using the browser.');
    first.finish();
    await until(async () => (await listJobs(TIC)).every((item) => item.state === 'done'), 5_000, 'both done');
    expect(order).toEqual(['first', 'second']);
  });
});

describe('stop', () => {
  it('stops a running job through its signal, and says so', async () => {
    const work = gated();
    const job = await startJob(TIC, { name: 'Long report', kind: 'task', run: work.run });
    const stopped = await stopJob(TIC, job.id);
    expect(stopped).toMatchObject({ state: 'stopped', summary: 'Stopped.' });
    work.finish();
    await waitForJobs(TIC);
    expect((await listJobs(TIC))[0]!.state).toBe('stopped');
  });

  it('removes a waiting job from its queue, so it never runs', async () => {
    const first = gated();
    let ran = false;
    await startJob(TIC, { name: 'Holder', kind: 'browser', holds: 'browser', run: first.run });
    const waiting = await startJob(TIC, { name: 'Queued', kind: 'browser', holds: 'browser', run: async () => { ran = true; return { state: 'done', summary: 'x' }; } });
    await stopJob(TIC, waiting.id);
    first.finish();
    await waitForJobs(TIC);
    expect(ran).toBe(false);
    expect((await listJobs(TIC)).find((item) => item.id === waiting.id)?.state).toBe('stopped');
  });
});

describe('restart', () => {
  it('says plainly what was lost when a job was running at restart', async () => {
    await mkdir(ticFolder(TIC), { recursive: true });
    const lost = { id: 'job_old', name: 'Old research', kind: 'research', state: 'running', progress: 'Reading sources', startedAt: 1, updatedAt: 2, trail: [] };
    await writeFile(path.join(ticFolder(TIC), 'jobs.json'), JSON.stringify({ jobs: [lost] }));
    const marked = await recoverJobs(TIC);
    expect(marked.map((job) => job.id)).toEqual(['job_old']);
    const [job] = await listJobs(TIC);
    expect(job).toMatchObject({ state: 'lost' });
    expect(job!.progress).toBe('Tic stopped before this finished. Ask again to start it.');
  });
});

describe('finding a job by its words', () => {
  it('names jobs briefly and finds one by the words in its name', () => {
    expect(shortName('Research on the EV battery recycling market in Australia for 2027')).toBe('EV battery recycling market');
    expect(shortName('look into office leases')).toBe('Office leases');
    const jobs = [{ id: 'a', name: 'EV battery recycling' }, { id: 'b', name: 'Supplier prices' }] as never;
    expect(jobNamed(jobs, 'the battery one')?.id).toBe('a');
    expect(jobNamed(jobs, 'banking')).toBeUndefined();
  });
});

describe('a channel hears a job start and finish', () => {
  it('gets one start message and one finish message, since a channel cannot edit here', async () => {
    const sent: string[] = [];
    registerChannelSender('telegram', TIC, async (_target, text) => void sent.push(text));
    const work = gated();
    await startJob(TIC, { name: 'Office leases', kind: 'research', channel: { channel: 'telegram', target: '42' }, run: work.run });
    expect(sent).toEqual(['Started Office leases. I will message you when it is done. Ask “how far is it?” any time.']);
    work.finish();
    await waitForJobs(TIC);
    expect(sent[1]).toBe('Finished.');
    expect(sent).toHaveLength(2);
  });
});
