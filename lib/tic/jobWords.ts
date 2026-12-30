/**
 * Asking about jobs in plain words: what is running, how far along it is, and stopping one by its name. Read before the
 * model, so these work from every chat while Tic is busy, and they never run a model turn.
 */
import { continueJob, jobNamed, listJobs, stopJob, type Job } from './jobs';
import { goalFromWords } from './goal';
import { shared } from './shared';

export type JobWords = { kind: 'list' } | { kind: 'progress' } | { kind: 'stop'; name: string } | { kind: 'continue'; name: string } | { kind: 'goal'; condition: string };

/** Starts a goal from a chat's words, given the finish line. Set by the service at start-up. */
type GoalStarter = (ticId: string, condition: string) => Promise<{ started: Job } | { refused: string }>;
const goalStarter = shared('jobWords.goalStarter', () => ({ start: null as GoalStarter | null }));

export function setGoalStarter(start: GoalStarter | null): void {
  goalStarter.start = start;
}

const LIST = /^(what are you (working|doing|up) ?(on|to)?|what('?s| is) (running|going on)|what jobs( are running)?|jobs|what are you up to)$/;
const PROGRESS = /^(how far( along)?( is it| is that)?|how('?s| is) (it|that|the [a-z ]+?) (going|coming along)|how is it coming along|any (update|news|progress))$/;
const STOP = /^(stop|cancel|end) (the )?(.+?) (one|job|task)$/;
/** Continue a job cut off by a restart. Only a lost job with these words is taken; any other message goes to the model. */
const CONTINUE = /^(continue|resume|pick up)(?: (?:the |with the |with |the ))?(.*?)(?: (?:one|job|task))?$/;

export function jobWords(text: string): JobWords | null {
  const goal = goalFromWords(text);
  if (goal) return { kind: 'goal', condition: goal };
  const words = text.trim().toLowerCase().replace(/[.!?…]+$/u, '').replace(/\s+/g, ' ');
  if (LIST.test(words)) return { kind: 'list' };
  if (PROGRESS.test(words)) return { kind: 'progress' };
  const stop = STOP.exec(words);
  if (stop) return { kind: 'stop', name: stop[3]! };
  const again = CONTINUE.exec(words);
  if (again) return { kind: 'continue', name: again[2] ?? '' };
  return null;
}

const ACTIVE = (job: Job) => job.state === 'running' || job.state === 'waiting';

/** Starts a lost job again, or says why it cannot be (shared by the words and by a Continue button). */
export async function continueJobWords(ticId: string, job: Job): Promise<string> {
  const result = await continueJob(ticId, job);
  if ('started' in result) return `Started “${result.started.name}” again. Ask how far it is any time.`;
  if (result.refused === 'changed') return `“${job.name}” changed something before it stopped, so I will not run it again from here. Ask me for it fresh if you want that.`;
  return `I no longer have what “${job.name}” was asked, so I cannot start it again. Ask me for it fresh.`;
}

/** A Continue button press: the lost job with that id, started again. Null when no lost job has the id. */
export async function continueById(ticId: string, jobId: string): Promise<string | null> {
  const job = (await listJobs(ticId)).find((item) => item.id === jobId && item.state === 'lost');
  return job ? continueJobWords(ticId, job) : null;
}

/** The words answering a job question, or null when there is no such question (a Continue with no lost job matching goes to the model). */
export async function answerJobWords(ticId: string, asked: JobWords): Promise<string | null> {
  const jobs = await listJobs(ticId);
  const active = jobs.filter(ACTIVE);
  if (asked.kind === 'stop') {
    const job = jobNamed(active, asked.name);
    if (!job) return `I cannot see a job called “${asked.name}”. Ask what I am working on to see the list.`;
    const stopped = await stopJob(ticId, job.id);
    return `Stopped ${stopped?.name ?? job.name}. Nothing else was started for it.`;
  }
  if (asked.kind === 'goal') {
    // Without a goal starter (no model set up), the words go to the model like any other message.
    if (!goalStarter.start) return null;
    const result = await goalStarter.start(ticId, asked.condition);
    if ('refused' in result) return result.refused;
    return `Started a goal: “${asked.condition}”. I will tell you when it is met, when it needs you, or when it stops. Ask how far it is any time.`;
  }
  if (asked.kind === 'continue') {
    const lost = jobs.filter((job) => job.state === 'lost');
    const job = asked.name ? jobNamed(lost, asked.name) : lost.length === 1 ? lost[0] : undefined;
    if (!job) return null;
    return continueJobWords(ticId, job as Job);
  }
  if (!active.length) return 'Nothing is running in the background right now.';
  return ['Here is what is running:', ...active.map((job) => `- ${job.name}: ${job.progress}`)].join('\n');
}
