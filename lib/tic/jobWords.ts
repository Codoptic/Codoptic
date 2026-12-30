/**
 * Asking about jobs in plain words: what is running, how far along it is, and stopping one by its name. Read before the
 * model, so these work from every chat while Tic is busy, and they never run a model turn. Anything they do not clearly
 * mean goes to the model (null), because a wrong catch here is a wrong answer.
 */
import { continueJob, jobNamed, listJobs, stopJob, type Job } from './jobs';
import { goalFromWords } from './goal';
import { shared } from './shared';
import { readThread } from './store';

export type JobWords =
  | { kind: 'list' }
  | { kind: 'progress' }
  | { kind: 'stop'; name: string; word: string }
  | { kind: 'continue'; name: string }
  | { kind: 'goal'; condition: string }
  | { kind: 'extend' };

/** Starts a goal from a chat's words, given the finish line. Set by the service at start-up. */
type GoalStarter = (ticId: string, condition: string) => Promise<{ started: Job } | { refused: string }>;
const goalStarter = shared('jobWords.goalStarter', () => ({ start: null as GoalStarter | null }));
/** Carries on a goal that stopped at its limit. Returns the words to say, or null when there is no such goal. */
const goalExtender = shared('jobWords.goalExtender', () => ({ extend: null as ((ticId: string) => Promise<string | null>) | null }));

export function setGoalExtender(extend: ((ticId: string) => Promise<string | null>) | null): void {
  goalExtender.extend = extend;
}

export function setGoalStarter(start: GoalStarter | null): void {
  goalStarter.start = start;
}

// Curly apostrophes from phone keyboards are read as straight ones.
const LIST = /^(what are you (working|doing|up) ?(on|to)?|what('?s| is) (running|going on)|what jobs( are running)?|jobs|what are you up to)$/;
const PROGRESS = /^(how far( along)?( is it| is that)?|how('?s| is) (it|that|the (job|one|task|research|thing)) (going|coming along)|how is it coming along|any (update|news|progress))$/;
const STOP = /^(stop|cancel|end) (the )?(.+?) (one|job|task)$/;
/** Continue a job cut off by a restart. Only a lost job with these words is taken; any other message goes to the model. */
const CONTINUE = /^(continue|resume|pick up)(?: (?:the |with the |with |the ))?(.*?)(?: (?:one|job|task))?$/;

/** Enough of a goal to know it by. The person's own message, just above, has all of it. */
function shortly(condition: string): string {
  const line = condition.replace(/\s+/gu, ' ');
  return line.length <= 160 ? line : `${line.slice(0, 160).replace(/\s+\S*$/u, '')}…`;
}

export function jobWords(text: string): JobWords | null {
  const goal = goalFromWords(text);
  if (goal) return { kind: 'goal', condition: goal };
  const words = text.trim().toLowerCase().replace(/[’‘]/gu, "'").replace(/[.!?…]+$/u, '').replace(/\s+/g, ' ');
  if (LIST.test(words)) return { kind: 'list' };
  if (/^extend( (it|the goal|that))?$/.test(words)) return { kind: 'extend' };
  if (PROGRESS.test(words)) return { kind: 'progress' };
  const stop = STOP.exec(words);
  if (stop) return { kind: 'stop', name: stop[3]!, word: stop[4]! };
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

/** True when the restart notice for this job was the last thing Tic said: no Tic reply has been written since it. */
async function noticeIsLast(ticId: string, job: Job): Promise<boolean> {
  if (job.noticedAt === undefined) return false;
  const thread = await readThread(ticId).catch(() => []);
  return !thread.some((entry) => entry.role === 'tic' && entry.at > job.noticedAt!);
}

/** The words answering a job question, or null when there is no such question (the model answers it). */
export async function answerJobWords(ticId: string, asked: JobWords): Promise<string | null> {
  const jobs = await listJobs(ticId);
  const active = jobs.filter(ACTIVE);
  if (asked.kind === 'stop') {
    const job = jobNamed(active, asked.name);
    if (job) {
      const stopped = await stopJob(ticId, job.id);
      return `Stopped ${stopped?.name ?? job.name}. Nothing else was started for it.`;
    }
    // Only a named job with nothing matching is said plainly, and only when a job is running; a to-do or subscription goes on to the model.
    if (asked.word === 'job' && active.length) return `I cannot see a job called “${asked.name}”. Ask what I am working on to see the list.`;
    return null;
  }
  if (asked.kind === 'extend') {
    if (!goalExtender.extend) return null;
    return goalExtender.extend(ticId);
  }
  if (asked.kind === 'goal') {
    // Without a goal starter (no model set up), the words go to the model like any other message.
    if (!goalStarter.start) return null;
    const result = await goalStarter.start(ticId, asked.condition);
    if ('refused' in result) return result.refused;
    return `Started a goal: “${shortly(asked.condition)}”. I will tell you when it is met, when it needs you, or when it stops. Ask how far it is any time.`;
  }
  if (asked.kind === 'continue') {
    const lost = jobs.filter((job) => job.state === 'lost');
    let job: Job | undefined;
    if (asked.name) job = jobNamed(lost, asked.name) as Job | undefined;
    else if (lost.length === 1 && (await noticeIsLast(ticId, lost[0]!))) job = lost[0];
    if (!job) return null;
    return continueJobWords(ticId, job);
  }
  // Nothing running: "any news" or "what are you up to" is for the model to answer, not a flat "nothing".
  if (!active.length) return null;
  return ['Here is what is running:', ...active.map((job) => `- ${job.name}: ${job.progress}`)].join('\n');
}
