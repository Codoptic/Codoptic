import { screenState } from '@/lib/live-view/hub';
import path from 'node:path';
import { composeAlert } from '@/lib/alerts/service';
import { projectRootForRun } from '@/lib/code-space/runtime/approvalRoots';
import { accessState } from '@/lib/code-space/runtime/fullAccess';
import { isPaused } from '@/lib/code-space/runtime/pauseSwitch';
import { listParkedToolCalls, type ParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import { getRunAbortSignal } from '@/lib/code-space/runtime/runAbortRegistry';
import { hasEnded, listRunRecords, wentOn, type RunIndexRecord } from '@/lib/code-space/runtime/runIndex';
import { readContinuation } from '@/lib/code-space/runtime/sessionContinuation';
import { listWakes, wakeView, type WakeView } from '@/lib/code-space/runtime/wakes/store';
import { redactSecretsDeep } from '@/lib/security/secrets';
import { isCritical } from './critical';
import type { HomeView, NeedView, RunView, TodayUsage } from './types';

/** What waits for the person, most urgent first, and the runs around it. */

const RUNS_SHOWN = 40;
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
    id: call.toolCallId, kind: 'approval', runId: run.runId, project: run.projectName, task: run.title, since: call.createdAt, message, toolCallId: call.toolCallId,
    critical: isCritical(call, run.projectRoot || (await projectRootForRun(run.runId))), site: call.grant ? 'this site' : undefined, atMac: call.setup !== undefined, ...(call.yours ? { yours: true } : {}), expiresAt: call.expiresAt,
  };
}

async function waitingIn(run: RunIndexRecord): Promise<NeedView[]> {
  const base = { runId: run.runId, project: run.projectName, task: run.title, since: run.updatedAt };
  if (isLive(run.runId)) return Promise.all(listParkedToolCalls(run.runId).map((call) => approval(run, call)));
  if (run.state === 'interrupted') {
    if (Date.now() - run.updatedAt > INTERRUPTED_MS || !(await readContinuation(run.sessionId, run.runId))) return [];
    return [{ ...base, id: `interrupted:${run.runId}`, kind: 'interrupted', message: { headline: 'The run was cut off', project: run.projectName, task: run.title, body: run.note, choices: [{ label: 'Carry on', say: 'Carry on from where you stopped.', tone: 'go' }], urgent: false } }];
  }
  if (run.state !== 'waiting') return [];
  const { message, target } = await composeAlert({ event: 'needsYou', run });
  if (target?.kind === 'question') return [{ ...base, id: `question:${run.runId}:${target.questionId}`, kind: 'question', message, questionId: target.questionId, several: message.ownWords?.startsWith('Pick one, send several') }];
  return target?.kind === 'review' ? [{ ...base, id: `review:${run.runId}`, kind: 'review', message }] : [];
}

const urgency = (need: NeedView) => (need.kind === 'approval' ? (need.critical ? 0 : 1) : need.kind === 'question' ? 2 : need.kind === 'review' ? 3 : 4);

export function runView(run: RunIndexRecord, superseded: boolean, saved: boolean, wake?: WakeView): RunView {
  const live = isLive(run.runId);
  return {
    runId: run.runId, project: run.projectName, title: run.title, mode: run.mode, state: run.state, needsLook: run.needsLook, note: run.note, startedAt: run.startedAt, updatedAt: run.updatedAt, endedAt: run.endedAt,
    model: run.model, filesChanged: run.filesChanged, turns: run.turns, tokens: run.tokens, usd: run.usd, live, canSay: live || (saved && !superseded), ...(live && screenState(run.runId).sources.length ? { screen: true } : {}), ...(run.state === 'asleep' && !superseded && wake ? { wake } : {}),
  };
}

/** Runs that started since midnight on this Mac. Their cost is an estimate, so it is summed only where it is known. */
export function todayOf(records: readonly RunIndexRecord[], now: number): TodayUsage {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  return records.filter((run) => run.startedAt >= midnight).reduce<TodayUsage>((sum, run) => ({ runs: sum.runs + 1, turns: sum.turns + run.turns, tokens: sum.tokens + run.tokens, usd: sum.usd + (run.usd ?? 0) }), { runs: 0, turns: 0, tokens: 0, usd: 0 });
}

export async function home(): Promise<HomeView> {
  const records = await listRunRecords(isLive);
  const old = wentOn(records);
  const now = Date.now();
  const needs = (await Promise.all([
    ...records.filter((run) => !old.has(run.runId) && !run.comparisonId).map(waitingIn),
    Promise.all(listParkedToolCalls('').map((call) => approval(withoutRun(call), call))),
  ])).flat().sort((a, b) => urgency(a) - urgency(b) || a.since - b.since);
  const waits = new Map((await listWakes()).map((wake) => [wake.sessionId, wakeView(wake)]));
  const runs = records.slice(0, RUNS_SHOWN).map((run) => runView(run, old.has(run.runId), hasEnded(run.state), waits.get(run.sessionId)));
  return redactSecretsDeep({ now, paused: isPaused(), access: { full: accessState().full, possible: accessState().possible }, needs, runs, today: todayOf(records, now) }) as HomeView;
}
