import { screenState } from '@/lib/live-view/hub';
import { buildId } from './build';
import { isWatchingFinish } from './watchFinish';
import { projectIdOf } from './projectId';
import path from 'node:path';
import { composeAlert } from '@/lib/alerts/service';
import { projectRootForRun } from '@/lib/code-space/runtime/approvalRoots';
import { accessState } from '@/lib/code-space/runtime/fullAccess';
import { phonePolicy } from './phonePolicy';
import { isPaused } from '@/lib/code-space/runtime/pauseSwitch';
import { listParkedToolCalls, type ParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import { isServerQuestion, serverOf } from '@/lib/code-space/runtime/mcp/serverQuestion';
import { getRunAbortSignal } from '@/lib/code-space/runtime/runAbortRegistry';
import { archivedIds, asListed, pinnedIds } from '@/lib/code-space/runtime/conversationList';
import { hasEnded, listRunRecords, wentOn, type RunIndexRecord, folderOfRun } from '@/lib/code-space/runtime/runIndex';
import { readContinuation } from '@/lib/code-space/runtime/sessionContinuation';
import { listQueuedSteer } from '@/lib/code-space/runtime/steerQueue';
import { listWakes, wakeView, type WakeView } from '@/lib/code-space/runtime/wakes/store';
import { redactSecretsDeep } from '@/lib/security/secrets';
import { isCritical } from './critical';
import { readPlanVersions } from '@/lib/code-space/runtime/planVersions';
import { mergedSince } from '@/lib/code-space/runtime/sessionCopy';
import type { HomeView, NeedView, QuestionView, RunView, SessionView, TodayUsage } from './types';

/** What waits for the person, most urgent first, and the runs around it. */

const RUNS_SHOWN = 40;
const SESSIONS_SHOWN = 40;
/** The newest runs that are checked for what waits for the person. Sessions are listed from every run on the Mac. */
const RUNS_READ = 400;
/** A run that stopped short longer ago than this is history, not something waiting. */
const INTERRUPTED_MS = 3 * 24 * 60 * 60_000;

export const isLive = (runId: string): boolean => {
  const signal = getRunAbortSignal(runId);
  return signal !== undefined && !signal.aborted;
};

/** Trust and tool-server questions belong to a folder, not to a run in the list. */
const withoutRun = (call: ParkedToolCall): RunIndexRecord => ({
  version: 1, runId: '', sessionId: '', projectRoot: call.cwd ?? '', projectName: path.basename(call.cwd ?? '') || 'Codoptic', title: 'Before a run starts', mode: 'code', state: 'waiting', startedAt: call.createdAt, updatedAt: call.createdAt, tokens: 0, turns: 0, pid: process.pid,
});

async function approval(run: RunIndexRecord, call: ParkedToolCall): Promise<NeedView> {
  const { message } = await composeAlert({ event: 'needsYou', run, call });
  return {
    id: call.toolCallId, kind: 'approval', runId: run.runId, sessionId: run.sessionId, project: run.projectName, task: run.title, since: call.createdAt, message, toolCallId: call.toolCallId,
    critical: isCritical(call, run.projectRoot || (await projectRootForRun(run.runId))), site: call.grant ? 'this site' : undefined, ...(!call.grant && !call.everyTime && !call.yours && !call.setup && call.runId && !isServerQuestion(call.name) ? { forRun: true, ...(call.suggestedRule ? { rule: call.suggestedRule } : {}) } : {}), atMac: call.setup !== undefined, ...(call.yours ? { yours: true } : {}), ...(isServerQuestion(call.name) ? { form: { server: serverOf(call.name), message: String(call.input.message ?? ''), fields: Array.isArray(call.input.fields) ? call.input.fields : [] } } : {}), expiresAt: call.expiresAt,
  };
}

async function waitingIn(run: RunIndexRecord): Promise<NeedView[]> {
  const base = { runId: run.runId, sessionId: run.sessionId, project: run.projectName, task: run.title, since: run.updatedAt };
  if (run.state === 'interrupted') {
    if (Date.now() - run.updatedAt > INTERRUPTED_MS || !(await readContinuation(run.sessionId, run.runId))) return [];
    return [{ ...base, id: `interrupted:${run.runId}`, kind: 'interrupted', message: { headline: 'The run was cut off', project: run.projectName, task: run.title, body: run.note, choices: [{ label: 'Carry on', say: 'Carry on from where you stopped.', tone: 'go' }], urgent: false } }];
  }
  if (run.state !== 'waiting') return [];
  const { message, target } = await composeAlert({ event: 'needsYou', run });
  if (target?.kind === 'question') {
    const saved = await readContinuation(run.sessionId, run.runId);
    const questions = saved?.questions.map((question): QuestionView => ({
      id: question.id, ...(question.header ? { header: question.header } : {}), question: question.question, ...(question.rationale ? { why: question.rationale } : {}), several: question.allowMultiple === true,
      options: question.options?.length ? question.options : question.choices.map((label) => ({ label })), ...(saved.answers[question.id] ? { answer: saved.answers[question.id] } : {}),
    }));
    return [{ ...base, id: `question:${run.runId}`, kind: 'question', message: questions && questions.length > 1 ? { ...message, headline: `${questions.length} questions for you`, body: questions.map((question) => question.question).join('\n'), detail: undefined } : message, ...(questions?.length ? { questions } : {}), questionId: target.questionId, several: message.ownWords?.startsWith('Pick one, send several') }];
  }
  return target?.kind === 'review' ? [{ ...base, id: `review:${run.runId}`, kind: 'review', message }] : [];
}

/** A finished plan run whose plan can still be built or sent back. */
const hasPlan = async (run: RunIndexRecord): Promise<boolean> => run.state === 'done' && (await readPlanVersions(folderOfRun(run), run.sessionId)).length > 0;

const urgency = (need: NeedView) => (need.kind === 'approval' ? (need.critical ? 0 : 1) : need.kind === 'question' ? 2 : need.kind === 'review' ? 3 : 4);

export function runView(run: RunIndexRecord, superseded: boolean, saved: boolean, wake?: WakeView, earlier = false): RunView {
  const live = isLive(run.runId);
  return {
    runId: run.runId, sessionId: run.sessionId, project: run.projectName, projectId: projectIdOf(folderOfRun(run)), title: run.title, mode: run.mode, ...(earlier ? { earlier } : {}), state: run.state, needsLook: run.needsLook, note: run.note, startedAt: run.startedAt, updatedAt: run.updatedAt, endedAt: run.endedAt,
    ...(run.ownCopy ? { ownCopy: true, ...(!live && run.homeRoot && run.endedAt && !mergedSince(run.homeRoot, run.sessionId, run.endedAt) ? { toMerge: true } : {}) } : {}), model: run.model, ...(run.agent ? { agent: run.agent } : {}), filesChanged: run.filesChanged, turns: run.turns, tokens: run.tokens, usd: run.usd, live, canSay: live || (saved && !superseded), ...(live && screenState(run.runId).sources.length ? { screen: true } : {}), ...(run.state === 'asleep' && !superseded && wake ? { wake } : {}),
    ...(isWatchingFinish(run.sessionId) ? { watching: true } : {}), ...(live && listQueuedSteer(run.runId).length ? { queued: listQueuedSteer(run.runId).map(({ id, text }) => ({ id, text })) } : {}),
  };
}

/** Runs that started since midnight on this Mac. Their cost is an estimate, so it is summed only where it is known. */
export function todayOf(records: readonly RunIndexRecord[], now: number): TodayUsage {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  return records.filter((run) => run.startedAt >= midnight).reduce<TodayUsage>((sum, run) => ({ runs: sum.runs + 1, turns: sum.turns + run.turns, tokens: sum.tokens + run.tokens, usd: sum.usd + (run.usd ?? 0) }), { runs: 0, turns: 0, tokens: 0, usd: 0 });
}

/** The runs the list shows: each conversation under its name, plus any run at work on this Mac, even one whose conversation was taken off the list. */
async function visibleRuns(all: RunIndexRecord[]): Promise<{ records: RunIndexRecord[]; titles: Map<string, string> }> {
  const listed = await asListed(all);
  const shown = new Set(listed.map((run) => run.runId));
  const records = [...listed, ...all.filter((run) => !shown.has(run.runId) && isLive(run.runId))].sort((a, b) => b.startedAt - a.startedAt);
  return { records, titles: new Map(listed.map((run) => [run.sessionId, run.title])) };
}

const sessionKey = (session: Pick<SessionView, 'updatedAt' | 'sessionId'>) => `${session.updatedAt}_${session.sessionId}`;

/** Newest first; two of the same moment by id, so a page never skips or repeats one. */
const newestFirst = (a: Pick<SessionView, 'updatedAt' | 'sessionId'>, b: Pick<SessionView, 'updatedAt' | 'sessionId'>) => b.updatedAt - a.updatedAt || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0);

/**
 * One page of conversations, newest first. `cursor` is the last one of the previous page; `query` matches the name, the project,
 * and what the person asked or was answered in any run of the conversation.
 */
export async function sessionPage(input: { cursor?: string; query?: string; archived?: boolean; pinned?: boolean } = {}): Promise<{ sessions: SessionView[]; nextCursor: string | null }> {
  const all = await listRunRecords(isLive, Number.POSITIVE_INFINITY);
  const { records, titles } = await visibleRuns(all);
  const [put, pinned] = await Promise.all([archivedIds(), pinnedIds()]);
  const asked = (input.query ?? '').trim().toLowerCase();
  const said = new Map<string, string>();
  if (asked) for (const run of all) said.set(run.sessionId, `${said.get(run.sessionId) ?? ''}\n${run.request ?? ''}\n${run.answer ?? ''}`);
  // Each conversation's newest run, from every run on this Mac: a conversation stays listed however many runs ago it started.
  const latest = new Map<string, RunIndexRecord>();
  for (const run of records) if (!run.comparisonId && !latest.has(run.sessionId)) latest.set(run.sessionId, run);
  let rows = [...latest.values()].map((run): SessionView => ({
    sessionId: run.sessionId, runId: run.runId, title: titles.get(run.sessionId) ?? run.title, project: run.projectName, state: run.state, needsLook: run.needsLook, live: isLive(run.runId), updatedAt: run.updatedAt, ...(put.has(run.sessionId) ? { archived: true } : {}), ...(pinned.has(run.sessionId) ? { pinned: true } : {}), ...(run.agent ? { agent: run.agent } : {}),
  })).filter((row) => put.has(row.sessionId) === Boolean(input.archived));
  if (input.pinned) rows = rows.filter((row) => row.pinned);
  if (asked) rows = rows.filter((row) => `${row.title}\n${row.project}\n${said.get(row.sessionId) ?? ''}`.toLowerCase().includes(asked));
  rows.sort(newestFirst);
  const cut = input.cursor?.indexOf('_') ?? -1;
  if (input.cursor && cut > 0) {
    const last = { updatedAt: Number(input.cursor.slice(0, cut)), sessionId: input.cursor.slice(cut + 1) };
    rows = rows.filter((row) => newestFirst(last, row) < 0);
  }
  const page = rows.slice(0, SESSIONS_SHOWN);
  return redactSecretsDeep({ sessions: page, nextCursor: rows.length > SESSIONS_SHOWN ? sessionKey(page[page.length - 1]!) : null }) as { sessions: SessionView[]; nextCursor: string | null };
}

const pinnedSessions = async () => (await sessionPage({ pinned: true })).sessions;

export async function home(): Promise<HomeView> {
  const all = await listRunRecords(isLive, Number.POSITIVE_INFINITY);
  const { records } = await visibleRuns(all);
  const recent = records.slice(0, RUNS_READ);
  const old = wentOn(recent);
  const now = Date.now();
  // A live run's own approvals are read for every live run, not only the recent ones that are not 'gone on': a run that asked a
  // question and was followed by a later run in its conversation can still be parked on an approval (and the terminal lists it).
  const needs = (await Promise.all([
    ...recent.filter((run) => !old.has(run.runId) && !run.comparisonId && !isLive(run.runId)).map(waitingIn),
    ...all.filter((run) => !run.comparisonId && isLive(run.runId)).map((run) => Promise.all(listParkedToolCalls(run.runId).map((call) => approval(run, call)))),
    Promise.all(listParkedToolCalls('').map((call) => approval(withoutRun(call), call))),
  ])).flat().sort((a, b) => urgency(a) - urgency(b) || a.since - b.since);
  const waits = new Map((await listWakes()).map((wake) => [wake.sessionId, wakeView(wake)]));
  const first = new Map<string, number>();
  for (const run of records) if (!run.comparisonId) first.set(run.sessionId, run.startedAt);
  const page = await sessionPage();
  const open = new Set(page.sessions.map((session) => session.runId));
  const [put, pinned] = await Promise.all([archivedIds(), pinnedIds()]);
  // Kept on top, wherever in the list it would be.
  const kept = pinned.size ? await pinnedSessions() : [];
  for (const session of kept) open.add(session.runId);
  const runs: RunView[] = records.filter((run, index) => index < RUNS_SHOWN || open.has(run.runId)).map((run) => ({ ...runView(run, old.has(run.runId), hasEnded(run.state), waits.get(run.sessionId), (first.get(run.sessionId) ?? run.startedAt) < run.startedAt), ...(put.has(run.sessionId) ? { archived: true } : {}), ...(pinned.has(run.sessionId) ? { pinned: true } : {}) }));
  // Looked up only for the few that ended in Plan mode and can still go on.
  const byRun = new Map(records.map((run) => [run.runId, run]));
  await Promise.all(runs.map(async (run) => { if (run.mode === 'plan' && run.canSay && !run.live && (await hasPlan(byRun.get(run.runId)!))) run.planReady = true; }));
  // The build's id is added after redaction, which could take it for a secret.
  return { ...(redactSecretsDeep({ now, paused: isPaused(), access: { full: accessState().full, possible: accessState().possible, policy: phonePolicy() }, needs, sessions: [...kept, ...page.sessions.filter((session) => !session.pinned)], sessionsCursor: page.nextCursor, runs, today: todayOf(all, now) }) as HomeView), build: buildId() };
}
