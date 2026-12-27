import { processShared } from '@/lib/processShared';
import { newRecordId, saveRecord } from './store';
import { SourceBook } from './book';
import type { ResearchDeps } from './model';
import { runResearch } from './engine';
import type { LocalDoc } from './local';
import type { ResearchRecord, ResearchSource } from './types';

/**
 * Runs that are going now, in this process. A stop or an added question reaches the run through here. The saved record is
 * the source of truth for everything else.
 */

interface ActiveRun {
  controller: AbortController;
  inbox: string[];
  /** Set while the plan waits for the person. */
  approve?: (questions: string[]) => void;
  /** Set when the report is deleted while it runs: nothing is written after that. */
  discarded?: boolean;
}

// One list for the whole server: a run started by the agent is stopped or changed from the report page's own route.
const active = processShared('research.active', () => new Map<string, ActiveRun>());

export interface StartOptions {
  question: string;
  deps: ResearchDeps;
  /** Local documents already read from the project. */
  localDocs?: LocalDoc[];
  /** A report this one continues: its sources are reused, and only what is missing is fetched. */
  parent?: ResearchRecord;
  parallel?: number;
  maxRounds?: number;
  /** Default true. False when the person named only local folders. */
  web?: boolean;
  /** The plan waits for the person before any page is read. */
  reviewPlan?: boolean;
  emit?: (message: string) => void;
}

export interface RunHandle {
  id: string;
  /** The report exists on disk, so its page can be opened. */
  saved: Promise<void>;
  /** Resolves with the final record, complete or partial. Never rejects. */
  done: Promise<ResearchRecord>;
}

export function isRunning(id: string): boolean {
  return active.has(id);
}

/** Stops a run. What was found is kept and written as a partial report. */
export function stopRun(id: string): boolean {
  const run = active.get(id);
  if (!run) return false;
  run.controller.abort();
  return true;
}

/** Adds a question to a run that is going. It becomes a lane of its own. */
export function askInRun(id: string, question: string): boolean {
  const run = active.get(id);
  if (!run) return false;
  run.inbox.push(question.trim().slice(0, 400));
  return true;
}

/** Ends a run whose report is being deleted, so its last save does not bring the report back. */
export function discardRun(id: string): void {
  const run = active.get(id);
  if (!run) return;
  run.discarded = true;
  run.controller.abort();
}

/** The person's plan: the questions to research, in order. False when no plan is waiting. */
export function approvePlan(id: string, questions: string[]): boolean {
  const approve = active.get(id)?.approve;
  if (!approve) return false;
  approve(questions);
  return true;
}

export function startResearch(opts: StartOptions): RunHandle {
  const now = Date.now();
  const id = newRecordId();
  const inherited: ResearchSource[] = (opts.parent?.sources ?? []).map((s) => ({ ...s, lanes: [] }));
  const record: ResearchRecord = {
    id,
    question: opts.question.trim().slice(0, 2000),
    title: opts.question.trim().slice(0, 200),
    status: 'running',
    stage: 'planning',
    stopped: false,
    parentId: opts.parent?.id,
    createdAt: now,
    updatedAt: now,
    pid: process.pid,
    outOfScope: [],
    lanes: [],
    sources: inherited,
    findings: [],
    claims: [],
    check: null,
    markdown: '',
    markedMarkdown: '',
    timings: {},
  };
  const book = new SourceBook(record.sources);
  for (const doc of opts.localDocs ?? []) book.addLocal(doc);

  const controller = new AbortController();
  const inbox: string[] = [];
  const run: ActiveRun = { controller, inbox };
  active.set(id, run);
  const confirmPlan = () =>
    new Promise<string[]>((resolve, reject) => {
      const stop = () => reject(Object.assign(new Error('Stopped.'), { name: 'AbortError' }));
      if (controller.signal.aborted) return stop();
      controller.signal.addEventListener('abort', stop, { once: true });
      run.approve = (questions) => {
        run.approve = undefined;
        controller.signal.removeEventListener('abort', stop);
        resolve(questions);
      };
    });

  // Saves run one after another, so the last state written is the last state made.
  let chain: Promise<void> = Promise.resolve();
  const save = (): Promise<void> => {
    const next = chain.then(() => (run.discarded ? undefined : saveRecord(record)));
    chain = next.catch(() => undefined);
    return next;
  };

  const saved = save();
  const done = (async () => {
    try {
      await saved;
      await runResearch({
        record,
        book,
        deps: opts.deps,
        signal: controller.signal,
        emit: (message) => opts.emit?.(message),
        save,
        takeInbox: () => inbox.splice(0),
        parallel: opts.parallel,
        maxRounds: opts.maxRounds,
        web: opts.web,
        ...(opts.reviewPlan ? { confirmPlan } : {}),
      });
    } catch (err) {
      record.status = 'failed';
      record.error = err instanceof Error ? err.message.slice(0, 240) : 'The research failed.';
    } finally {
      active.delete(id);
      await save().catch(() => undefined);
    }
    return record;
  })();
  return { id, saved, done };
}
