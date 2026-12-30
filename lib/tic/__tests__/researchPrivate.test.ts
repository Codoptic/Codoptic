/** Deep research from Tic in a private conversation: the local model only, with web search off, and a job that keeps that route. */
import { describe, expect, it } from 'vitest';
import { NoLocalModel } from '../model';
import { listJobs, waitForJobs } from '../jobs';
import { startResearchJob, type ResearchJobPort } from '../researchJob';
import { workTools } from '../tools/work';
import { useStateDir } from './adversary-harness';

const TIC = 'tic_research_private';
useStateDir();

type Start = { question: string; options?: { local?: boolean } };

/** A research port that records how each report was started, and never reads the web. */
function recordingPort(startFails: Error | null = null) {
  const starts: Start[] = [];
  const port: ResearchJobPort & { starts: Start[] } = {
    starts,
    start: async (question, options) => {
      starts.push({ question, ...(options ? { options } : {}) });
      if (startFails) throw startFails;
      return { id: 'rep_p1' };
    },
    running: async () => false,
    record: async () => ({ id: 'rep_p1', question: 'q', title: 'Salary check', status: 'complete', stage: 'done', stopped: false, createdAt: 1, updatedAt: 1, pid: 1, sources: [] }) as never,
    stop: () => true,
  };
  return port;
}

describe('deep research in a private conversation', () => {
  it('answers on the local model only, and says so plainly when no local model is ready', async () => {
    const port = recordingPort(new NoLocalModel());
    const deep = workTools({ folder: '/nonexistent-tic-folder', research: port }).find((tool) => tool.spec.name === 'deep_research')!;
    const result = await deep.run({ question: 'Is my salary of 150k fair for a nurse?' }, { ticId: TIC, via: 'telegram', private: true });
    // Only the local route was asked for: no cloud model and no web search.
    expect(port.starts).toEqual([{ question: 'Is my salary of 150k fair for a nurse?', options: { local: true } }]);
    expect(String(result.text)).toContain('model on this Mac');
    expect(String(result.text)).toContain('public version');
    expect(String(result.text)).toContain('without the private parts');
    expect(await listJobs(TIC)).toEqual([]);
  });

  it('a public question still uses the research engine as before, not the local route', async () => {
    const port = recordingPort();
    const deep = workTools({ folder: '/nonexistent-tic-folder', research: port }).find((tool) => tool.spec.name === 'deep_research')!;
    await deep.run({ question: 'How many solar farms are in Queensland?' }, { ticId: TIC, via: 'telegram' });
    expect(port.starts[0]!.options?.local).toBeFalsy();
  });

  it('a job started on the local route keeps it, so a restart does not send the question to a cloud model', async () => {
    const port = recordingPort();
    const job = await startResearchJob(TIC, 'Is my salary of 150k fair for a nurse?', port, { local: true });
    await waitForJobs(TIC);
    expect(job).toMatchObject({ local: true });
    expect(port.starts).toEqual([{ question: 'Is my salary of 150k fair for a nurse?', options: { local: true } }]);
  });
});
