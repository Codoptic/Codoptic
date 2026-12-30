/** Deep research as a job: it starts at once, Tic stays free, the chat hears the start and the finish, and a stop ends it. */
import { describe, expect, it } from 'vitest';
import { listJobs, stopJob, waitForJobs } from '../jobs';
import { registerChannelSender } from '../channelReplies';
import { startResearchJob, type ResearchJobPort } from '../researchJob';
import { useStateDir } from './adversary-harness';

const TIC = 'tic_test';
useStateDir();

/** A research port whose report stays running for `polls` checks, then completes. */
function fakePort(polls: number, overrides: Partial<{ status: 'complete' | 'failed'; error: string; stopped: boolean }> = {}) {
  let left = polls;
  const stopped: string[] = [];
  const port: ResearchJobPort = {
    start: async () => ({ id: 'rep_office' }),
    running: async () => left-- > 0,
    record: async () => ({
      id: 'rep_office', title: 'Office leases in Sydney', status: overrides.status ?? 'complete', stopped: overrides.stopped ?? false,
      error: overrides.error, sources: [{}, {}, {}],
    } as never),
    stop: (id) => { stopped.push(id); return true; },
  };
  return { port, stopped };
}

const noWait = async () => undefined;

describe('deep research as a job', () => {
  it('starts at once, and the finish says the title, the sources and how to open the full report', async () => {
    const sent: string[] = [];
    registerChannelSender('telegram', TIC, async (_target, text) => void sent.push(text));
    const { port } = fakePort(2);
    const job = await startResearchJob(TIC, 'Research office leases in Sydney', port, { sleep: noWait, channel: { channel: 'telegram', target: '42' } });
    expect(job.kind).toBe('research');
    expect(job.name).toBe('Office leases in Sydney');
    await waitForJobs(TIC);
    const [done] = await listJobs(TIC);
    expect(done?.state).toBe('done');
    expect(done?.summary).toBe('Research “Office leases in Sydney” is ready: 3 sources. Open the full report with research_report and id rep_office.');
    expect(sent[0]).toMatch(/^Started Office leases in Sydney\./);
    expect(sent[1]).toBe(done?.summary);
  });

  it('says plainly when the report failed', async () => {
    const { port } = fakePort(0, { status: 'failed', error: 'the search service was down' });
    await startResearchJob(TIC, 'Research solar leases', port, { sleep: noWait });
    await waitForJobs(TIC);
    const failed = (await listJobs(TIC)).find((job) => job.name === 'Solar leases');
    expect(failed).toMatchObject({ state: 'failed' });
    expect(failed?.summary).toBe('Research “Office leases in Sydney” failed: the search service was down.');
  });

  it('stops the report when the job is stopped, and keeps what was found', async () => {
    const { port, stopped } = fakePort(1000);
    const job = await startResearchJob(TIC, 'Research battery storage', port, { sleep: async () => new Promise((resolve) => setTimeout(resolve, 1)) });
    await stopJob(TIC, job.id);
    await waitForJobs(TIC);
    expect(stopped).toEqual(['rep_office']);
    expect((await listJobs(TIC)).find((item) => item.id === job.id)).toMatchObject({ state: 'stopped' });
  });
});
