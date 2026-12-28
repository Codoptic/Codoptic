import pLimit from 'p-limit';
import type { SourceBook } from './book';
import type { ResearchDeps } from './model';
import { GAPS_SYSTEM, PLAN_SYSTEM, today } from './prompts';
import { newLane, runLane, throwIfAborted, type RunCtx } from './lanes';
import { assemble, checkClaims, compareFindings, counts, parseBody, partialReport, sections, titleOf, writeRaw, type ReportState } from './report';
import { describeError, isAbort, parseJsonObject, untrusted } from './text';
import type { Lane, ReportStage, ResearchRecord } from './types';

/**
 * The deep research run: plan, lanes in parallel, a gap check, the writer, then the checks. A stop keeps what was found
 * and writes a partial report marked as such. The record is saved at every stage, so the page can follow it.
 */

export interface EngineInput {
  record: ResearchRecord;
  book: SourceBook;
  deps: ResearchDeps;
  signal?: AbortSignal;
  emit: (message: string) => void;
  save: () => Promise<void>;
  /** Questions added while the run goes. Each becomes a lane of its own. */
  takeInbox?: () => string[];
  /** Lanes at once. Default 4. */
  parallel?: number;
  /** Safety bound on rounds per lane. A lane normally stops earlier, when two rounds add nothing new. */
  maxRounds?: number;
  /** Waits for the person to approve the plan, and gives the questions they kept, changed or added. Without it the run starts at once. */
  confirmPlan?: () => Promise<string[]>;
  /** Default true. False when only local folders were named. */
  web?: boolean;
  /** The stage a carried-on report stopped at. Unset for a new report. */
  resumeFrom?: ReportStage;
}

const DEFAULT_PARALLEL = 8;
/** Only a backstop: a lane ends when its question is settled or two rounds add nothing. */
const DEFAULT_MAX_ROUNDS = 40;
const MIN_LANES = 3;
const MAX_LANES = 8;
const MAX_GAP_LANES = 2;

/** Lanes for the plan a person approved: one they left as it was keeps its searches, a new or reworded one is searched by its own words. */
function approvedLanes(record: ResearchRecord, questions: string[]): Lane[] {
  return questions.map((question, i) => {
    const same = record.lanes.find((lane) => lane.question === question.trim());
    return same ? { ...same, id: `L${i + 1}` } : { ...newLane(record, question, `Answers: ${question}`, [question.slice(0, 300)], 'question'), id: `L${i + 1}` };
  });
}

export async function runResearch(input: EngineInput): Promise<void> {
  const { record, deps, signal } = input;
  const started = Date.now();
  const ctx: RunCtx = { record, book: input.book, deps, signal, emit: input.emit, save: input.save, maxRounds: input.maxRounds ?? DEFAULT_MAX_ROUNDS, web: input.web ?? true };
  const timed = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = Date.now();
    try {
      return await fn();
    } finally {
      record.timings[name] = (record.timings[name] ?? 0) + Date.now() - t0;
    }
  };
  const setStage = async (stage: ReportStage) => {
    record.stage = stage;
    record.updatedAt = Date.now();
    await input.save();
  };
  let state: ReportState | null = null;
  // A carried-on report keeps its plan, finished questions and pages. It goes on from the stage it stopped at.
  const from: ReportStage = input.resumeFrom ?? 'planning';
  try {
    if (record.lanes.length === 0) {
      await setStage('planning');
      const plan = await timed('plan', () => planLanes(record.question, deps, signal));
      record.outOfScope = plan.outOfScope;
      record.lanes = plan.lanes.map((p, i) => newLane(record, p.question, p.settles, p.firstQueries, 'plan', i));
      if (input.confirmPlan) {
        // Registered before the stage is saved, so a plan that shows as waiting can always be approved.
        const approval = input.confirmPlan();
        approval.catch(() => undefined);
        await setStage('plan_ready');
        record.lanes = approvedLanes(record, await approval);
      }
      input.emit(`Plan: ${record.lanes.length} lanes`);
      await input.save();
    }

    // The writer and the checks rerun from stored findings, so only the lanes and the gap check are skipped for them.
    if (from !== 'writing' && from !== 'checking') {
      await setStage('researching');
      // A page that failed earlier is tried again, even when this run's search does not find it.
      const failed = record.sources.filter((source) => source.kind === 'web' && source.status === 'unreadable');
      if (failed.length) {
        await Promise.all(failed.map((source) => input.book.ensureRead(source, deps.read, source.lanes[0] ?? 'retry', signal)));
        await input.save();
      }
      // Questions that finished are not researched again. Every other lane runs, including one a restart or error cut off.
      for (const lane of record.lanes) {
        if (lane.state !== 'done') {
          lane.state = 'queued';
          lane.note = undefined;
        }
      }
      await timed('research', () => runLanes(ctx, record.lanes.filter((lane) => lane.state !== 'done'), input.parallel ?? DEFAULT_PARALLEL, input.takeInbox));
      throwIfAborted(signal);

      await setStage('gaps');
      // The gap check runs once per report: when gap lanes already exist, it has run.
      const gapsRan = record.lanes.some((lane) => lane.origin === 'gap');
      // The gap check is extra. If it fails, the report goes on from the lanes it has.
      const gaps = gapsRan
        ? []
        : await timed('gaps', () => gapLanes(record, deps, signal)).catch((err: unknown) => {
            if (isAbort(err)) throw err;
            input.emit(`Gap check skipped: ${describeError(err)}`);
            return [] as PlannedLane[];
          });
      // Runs even with no gap lanes, so a question the person added during the check still gets its lane.
      const added = gaps.map((g, i) => newLane(record, g.question, g.settles, g.firstQueries, 'gap', i));
      record.lanes.push(...added);
      if (added.length) input.emit(`Gap check: ${added.length} more lane${added.length === 1 ? '' : 's'}`);
      await timed('research', () => runLanes(ctx, added, input.parallel ?? DEFAULT_PARALLEL, input.takeInbox));
      throwIfAborted(signal);
    }

    input.book.renumber(record.findings);
    await setStage('writing');
    record.conflicts = [];
    const raw = await timed('write', () => writeRaw(record, deps, signal));
    state = parseBody(raw, record);
    record.title = titleOf(raw, record.question);
    record.claims = state.claims;
    const unchecked = assemble(state, record);
    const uncheckedTail = sections(record, state, true);
    record.markdown = `${unchecked.body}\n\n${uncheckedTail.plain}`.trim();
    record.markedMarkdown = `${unchecked.marked}\n\n${uncheckedTail.marked}`.trim();
    await input.save();

    await setStage('checking');
    input.emit(`Checking ${state.claims.length} claim${state.claims.length === 1 ? '' : 's'}`);
    await timed('check', () => checkClaims(state!, record, deps, signal));
    record.claims = state.claims;
    record.check = counts(state, state.uncited);
    // A failed comparison leaves the report as it is: the other checks still stand.
    record.conflicts = await timed('compare', () => compareFindings(record, deps, signal)).catch((err: unknown) => {
      if (isAbort(err)) throw err;
      input.emit(`Source comparison skipped: ${describeError(err)}`);
      return [];
    });
    const body = assemble(state, record);
    const tail = sections(record, state, false);
    record.markdown = `${body.body}\n\n${tail.plain}`.trim();
    record.markedMarkdown = `${body.marked}\n\n${tail.marked}`.trim();
    record.status = 'complete';
    input.emit(`Checked: ${record.check.supported} supported, ${record.check.partly} partly, ${record.check.notSupported + record.check.contradicted} not confirmed`);
  } catch (err) {
    if (isAbort(err)) {
      record.stopped = true;
      record.error = 'Stopped. What was found is kept.';
      input.emit('Stopped. What was found is kept.');
    } else {
      record.error = describeError(err);
    }
    record.status = record.stopped || record.findings.length > 0 || state ? 'partial' : 'failed';
    if (state) {
      // The writer had finished: keep its text, with the claims checked so far, and say what was not checked.
      record.claims = state.claims;
      const body = assemble(state, record);
      const tail = sections(record, state, true);
      record.markdown = `${body.body}\n\n${tail.plain}`.trim();
      record.markedMarkdown = `${body.marked}\n\n${tail.marked}`.trim();
    } else {
      const reason = record.stopped ? 'The research was stopped before the report was written.' : `The report was not written: ${record.error ?? 'unknown error'}.`;
      const partial = partialReport(record, reason);
      record.markdown = partial.plain;
      record.markedMarkdown = partial.marked;
    }
  } finally {
    record.timings.total = Date.now() - started;
    // A report that did not finish keeps the stage it stopped at, so a carry-on knows where to go on from.
    if (record.status === 'complete') record.stage = 'done';
    record.updatedAt = Date.now();
    await input.save().catch(() => undefined);
  }
}

export interface PlannedLane {
  question: string;
  settles: string;
  firstQueries: string[];
}

/** Asks for 3 to 8 lanes. A reply outside that range is sent back once with the count. */
export async function planLanes(question: string, deps: ResearchDeps, signal?: AbortSignal): Promise<{ lanes: PlannedLane[]; outOfScope: string[] }> {
  let feedback = '';
  let last = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await deps.model('plan', PLAN_SYSTEM, `Today is ${today()}.\nQuestion: ${question}${feedback}`, signal);
    const parsed = parseJsonObject(reply);
    const lanes = (Array.isArray(parsed?.lanes) ? parsed.lanes : []).map(readLane).filter((l): l is PlannedLane => l !== null);
    last = lanes.length;
    if (lanes.length >= MIN_LANES && lanes.length <= MAX_LANES) {
      const outOfScope = Array.isArray(parsed?.outOfScope) ? parsed.outOfScope.filter((x): x is string => typeof x === 'string').slice(0, 10) : [];
      return { lanes, outOfScope };
    }
    feedback = `\nYour last reply had ${lanes.length} lanes. Reply with ${MIN_LANES} to ${MAX_LANES} lanes.`;
  }
  throw new Error(`The planner did not give ${MIN_LANES} to ${MAX_LANES} lanes (last reply had ${last}).`);
}

function readLane(item: unknown): PlannedLane | null {
  const v = item as Record<string, unknown>;
  if (!v || typeof v.question !== 'string' || !v.question.trim()) return null;
  return {
    question: v.question,
    settles: typeof v.settles === 'string' ? v.settles : '',
    firstQueries: Array.isArray(v.firstQueries) ? v.firstQueries.filter((q): q is string => typeof q === 'string') : [],
  };
}

/** Runs lanes with a limit on how many run at once. Questions added during the run start as lanes of their own. */
async function runLanes(ctx: RunCtx, lanes: Lane[], parallel: number, takeInbox?: () => string[]): Promise<void> {
  const limit = pLimit(Math.max(1, parallel));
  const tasks: Promise<void>[] = [];
  const launch = (lane: Lane) => {
    tasks.push(
      limit(async () => {
        await runLane(lane, ctx);
        for (const question of takeInbox?.() ?? []) {
          const added = newLane(ctx.record, question, `Answers: ${question}`, [question], 'question');
          ctx.record.lanes.push(added);
          launch(added);
        }
      }),
    );
  };
  lanes.forEach(launch);
  for (let i = 0; i < tasks.length; i++) await tasks[i];
  // A question that arrived after the last lane finished still gets its lane.
  const late = takeInbox?.() ?? [];
  if (late.length) {
    const added = late.map((question) => {
      const lane = newLane(ctx.record, question, `Answers: ${question}`, [question], 'question');
      ctx.record.lanes.push(lane);
      return lane;
    });
    await runLanes(ctx, added, parallel, takeInbox);
  }
}

/** One look over the lanes after they ran. It may open up to two more lanes, and only once. */
export async function gapLanes(record: ResearchRecord, deps: ResearchDeps, signal?: AbortSignal): Promise<PlannedLane[]> {
  const lines = record.lanes.map((lane) => {
    const found = record.findings.filter((f) => f.lane === lane.id).map((f) => `- ${f.statement}`);
    return `${lane.question} (${lane.state})\n${found.join('\n') || '- nothing found'}`;
  });
  const user = `Question: ${record.question}\n\nLanes and findings:\n${untrusted(lines.join('\n\n'))}`;
  const parsed = parseJsonObject(await deps.model('gaps', GAPS_SYSTEM, user, signal));
  const gaps = Array.isArray(parsed?.gaps) ? parsed.gaps.map(readLane).filter((g): g is PlannedLane => g !== null) : [];
  return gaps.slice(0, MAX_GAP_LANES);
}
