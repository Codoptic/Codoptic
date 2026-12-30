/**
 * Asking about jobs in plain words: what is running, how far along it is, and stopping one by its name. Read before the
 * model, so these work from every chat while Tic is busy, and they never run a model turn.
 */
import { jobNamed, listJobs, stopJob, type Job } from './jobs';

export type JobWords = { kind: 'list' } | { kind: 'progress' } | { kind: 'stop'; name: string };

const LIST = /^(what are you (working|doing|up) ?(on|to)?|what('?s| is) (running|going on)|what jobs( are running)?|jobs|what are you up to)$/;
const PROGRESS = /^(how far( along)?( is it| is that)?|how('?s| is) (it|that|the [a-z ]+?) (going|coming along)|how is it coming along|any (update|news|progress))$/;
const STOP = /^(stop|cancel|end) (the )?(.+?) (one|job|task)$/;

export function jobWords(text: string): JobWords | null {
  const words = text.trim().toLowerCase().replace(/[.!?…]+$/u, '').replace(/\s+/g, ' ');
  if (LIST.test(words)) return { kind: 'list' };
  if (PROGRESS.test(words)) return { kind: 'progress' };
  const stop = STOP.exec(words);
  if (stop) return { kind: 'stop', name: stop[3]! };
  return null;
}

const ACTIVE = (job: Job) => job.state === 'running' || job.state === 'waiting';

/** The words answering a job question, or null when there is no such question. */
export async function answerJobWords(ticId: string, asked: JobWords): Promise<string> {
  const jobs = await listJobs(ticId);
  const active = jobs.filter(ACTIVE);
  if (asked.kind === 'stop') {
    const job = jobNamed(active, asked.name);
    if (!job) return `I cannot see a job called “${asked.name}”. Ask what I am working on to see the list.`;
    const stopped = await stopJob(ticId, job.id);
    return `Stopped ${stopped?.name ?? job.name}. Nothing else was started for it.`;
  }
  if (!active.length) return 'Nothing is running in the background right now.';
  return ['Here is what is running:', ...active.map((job) => `- ${job.name}: ${job.progress}`)].join('\n');
}
