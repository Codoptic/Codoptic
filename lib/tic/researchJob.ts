/**
 * Deep research run as a job. The report itself is made by lib/research, which keeps its own record and survives a restart;
 * this only watches it, says where it got to, and gives the chat a short summary with the report's id to open in full.
 */
import type { ResearchRecord } from '@/lib/research/types';
import { shortName, startJob, type Job, type JobOutcome } from './jobs';
import type { ReplyTo } from './types';

/** The part of lib/research a job needs. Tests use a fake; the real port wraps start, record, running and stopRun. */
export interface ResearchJobPort {
  /** `local` is set only for a private conversation: the report is then written by the model on this Mac, with web search off. */
  start(question: string, options?: { local?: boolean; root?: string; folders?: string[] }): Promise<{ id: string }>;
  running(id: string): Promise<boolean>;
  record(id: string): Promise<ResearchRecord | null>;
  stop(id: string): unknown;
}

export interface ResearchJobOptions {
  channel?: ReplyTo;
  thread?: string;
  /** Waits between checks; returns early when the job is stopped. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  pollMs?: number;
  /** A report already started by lib/research: the job watches it instead of starting another. */
  researchId?: string;
  /** Private conversation: the local model only. Kept on the job so a restart keeps the same route. */
  local?: boolean;
  /** The folders the local model reads, under `root`. */
  root?: string;
  folders?: string[];
}

const defaultSleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** Starts a research report as a job. Returns at once; the job's name is the short form of the question. */
/** What the job says once its report has an outcome. Shared by a live run and by the check after a restart. */
function outcomeOf(record: ResearchRecord | null, id: string): JobOutcome {
  if (!record) return { state: 'failed', summary: `The report ${id} could not be read.` };
  if (record.status === 'failed') return { state: 'failed', summary: `Research “${record.title}” failed${record.error ? `: ${record.error}` : ''}.` };
  const partly = record.status === 'partial' ? ' partly' : '';
  return {
    state: 'done',
    summary: `Research “${record.title}” is${partly} ready: ${record.sources.length} sources. Open the full report with research_report and id ${id}.`,
  };
}

/**
 * After a restart: the outcome of a research job whose report has finished, read from the report itself. Null while the report
 * is still running, so the job is then marked lost rather than guessed at. Nothing is started again here.
 */
export function researchOutcome(port: ResearchJobPort): (job: Job) => Promise<JobOutcome | null> {
  return async (job) => {
    if (job.kind !== 'research' || !job.recordId) return null;
    if (await port.running(job.recordId)) return null;
    const record = await port.record(job.recordId);
    return record ? outcomeOf(record, job.recordId) : null;
  };
}

/** Starts a research report as a job. Returns at once; the job's name is the short form of the question. */
export function startResearchJob(ticId: string, question: string, port: ResearchJobPort, options: ResearchJobOptions = {}): Promise<Job> {
  const sleep = options.sleep ?? defaultSleep;
  return startJob(ticId, {
    name: shortName(question),
    kind: 'research',
    // Reading public sources again changes nothing outside Tic, so a restart may start it again on the person's Continue.
    request: question,
    safe: true,
    ...(options.local ? { local: true } : {}),
    ...(options.channel ? { channel: options.channel } : {}),
    ...(options.thread ? { thread: options.thread } : {}),
    run: async (run) => {
      const id = options.researchId ?? (await port.start(question, options.local ? { local: true, root: options.root, folders: options.folders } : undefined)).id;
      await run.record(id);
      await run.progress(`Reading sources for report ${id}.`);
      while (await port.running(id)) {
        if (run.signal.aborted) {
          port.stop(id);
          return { state: 'done', summary: 'Stopped.' };
        }
        await sleep(options.pollMs ?? 2_000, run.signal);
      }
      return outcomeOf(await port.record(id), id);
    },
  });
}
