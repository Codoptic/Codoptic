import { processShared } from '@/lib/processShared';
import { cutOffRecords, listRecords, loadRecord, newRecordId, saveRecord } from './store';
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
  /** The project folders its local documents came from. */
  folders?: string[];
  ranOn?: ResearchRecord['ranOn'];
  byAgent?: boolean;
  /** A stored report to carry on from. Its finished questions and pages are kept. */
  resume?: ResearchRecord;
  emit?: (message: string) => void;
}

/** Ids whose run is being set up. Set before any read, so two carry-on requests cannot both start a worker. */
const starting = processShared('research.starting', () => new Set<string>());

export type ResumeRefusal = 'missing' | 'running' | 'complete';

/**
 * Carries on a stored report that stopped (restart, error or a stop). A report that is still running, here or in another
 * process, is refused, so two workers never write one report.
 */
export async function resumeRun(id: string, deps: ResearchDeps, emit?: (message: string) => void, restarts?: number): Promise<{ ok: true; handle: RunHandle } | { ok: false; reason: ResumeRefusal }> {
  if (active.has(id) || starting.has(id)) return { ok: false, reason: 'running' };
  starting.add(id);
  try {
    const stored = await loadRecord(id).catch(() => null);
    if (!stored) return { ok: false, reason: 'missing' };
    if (stored.status === 'running') return { ok: false, reason: 'running' };
    if (stored.status === 'complete') return { ok: false, reason: 'complete' };
    return { ok: true, handle: startResearch({ question: stored.question, deps, resume: restarts === undefined ? stored : { ...stored, restarts }, web: stored.web, emit }) };
  } finally {
    starting.delete(id);
  }
}

/** A report that brings the server down must not do it for ever. */
const MAX_RESTARTS = 3;

/**
 * Reports a restart cut off go on by themselves, on the model they ran on. Left alone: a plan that still waits for the person,
 * a report an agent's run will ask for again, and one that was carried on this way too often.
 */
export async function resumeAfterRestart(depsFor: (record: ResearchRecord) => Promise<ResearchDeps | null>): Promise<string[]> {
  const resumed: string[] = [];
  for (const id of await cutOffRecords()) {
    const record = await loadRecord(id);
    if (!record || record.byAgent || record.stage === 'plan_ready' || (record.restarts ?? 0) >= MAX_RESTARTS) continue;
    const deps = await depsFor(record);
    if (!deps) continue;
    const result = await resumeRun(id, deps, undefined, (record.restarts ?? 0) + 1);
    if (result.ok) resumed.push(id);
  }
  return resumed;
}

/** An unfinished report an agent asked for in the last day with the same question and sources, to go on with, not to start over. */
export async function unfinishedLike(question: string, web: boolean, folders: string[]): Promise<string | null> {
  const since = Date.now() - 24 * 60 * 60_000;
  for (const row of await listRecords()) {
    if (row.status !== 'partial' || row.createdAt < since || row.question !== question.trim().slice(0, 2000)) continue;
    const record = await loadRecord(row.id);
    if (record?.byAgent && (record.web ?? true) === web && (record.folders ?? []).join('\n') === folders.join('\n')) return row.id;
  }
  return null;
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
  const id = opts.resume?.id ?? newRecordId();
  // A page the first report could not read is tried again: the site may have been down, or a wall may have gone.
  const inherited: ResearchSource[] = (opts.parent?.sources ?? []).map((s) => (s.status === 'unreadable' ? { ...s, status: 'not_read' as const, error: undefined, passages: '', truncated: undefined, lanes: [] } : { ...s, lanes: [] }));
  const record: ResearchRecord = opts.resume
    ? // Carried on: the plan, findings, pages and timings stay; the run is live again.
      { ...opts.resume, status: 'running', stopped: false, error: undefined, pid: process.pid, updatedAt: now, timings: { ...opts.resume.timings }, conflicts: opts.resume.conflicts ?? [] }
    : {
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
        web: opts.web ?? true,
        ...(opts.folders?.length ? { folders: opts.folders } : {}),
        ...(opts.ranOn ? { ranOn: opts.ranOn } : {}),
        ...(opts.byAgent ? { byAgent: true } : {}),
        outOfScope: [],
        lanes: [],
        sources: inherited,
        findings: [],
        claims: [],
        conflicts: [],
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
      const finish = () => {
        run.approve = undefined;
        controller.signal.removeEventListener('abort', stop);
      };
      const stop = () => {
        finish();
        reject(Object.assign(new Error('Stopped.'), { name: 'AbortError' }));
      };
      if (controller.signal.aborted) return stop();
      controller.signal.addEventListener('abort', stop, { once: true });
      run.approve = (questions) => {
        finish();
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
        ...(opts.resume ? { resumeFrom: opts.resume.stage } : {}),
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
