import { extractBuildPlanPath } from '@/lib/code-space/planBuild';
import type { AwayRun } from '@/lib/code-space/client/runRequests';
import { rewoundSession } from './editPromptRewind';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';
import { IN_FLIGHT_SESSION_STATUSES } from './agentEvents';

const SETTLED_STATUSES: ReadonlyArray<CodeSpaceAgentSession['status']> = ['idle', 'verified', 'needs_review', 'cancelled', 'blocked', 'interrupted', 'waiting_review'];

/** The newest run the session started: the user message that carries the runId stamped by run.created. */
export function latestRunId(session: CodeSpaceAgentSession): string | null {
  if (session.followRunId) return session.followRunId;
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    const message = session.messages[index];
    if (message?.role === 'user' && message.metadata?.runId) return message.metadata.runId;
  }
  return session.runCursor?.runId ?? null;
}

/**
 * True when a persisted session still claims to be mid-run. Terminal and parked states (verified,
 * needs review, cancelled, blocked, interrupted, waiting on a patch review) are left alone, unless the
 * runtime status still says 'running' with a finalised-looking status (agent_done arrived but the
 * page unloaded before run.completed).
 */
export function isInFlightSession(session: CodeSpaceAgentSession): boolean {
  if (session.archived) return false;
  // The page lost its connection to a run that may still be going: follow it again (a reload, or Try again).
  if (session.status === 'interrupted' && session.connectionLost) return true;
  if (IN_FLIGHT_SESSION_STATUSES.includes(session.status)) return true;
  if (SETTLED_STATUSES.includes(session.status)) return false;
  return session.runtimeStatus === 'running';
}

export interface ReattachCandidate {
  session: CodeSpaceAgentSession;
  runId: string;
  /** Stored event cursor for that run; '0' (replay everything) when unknown. */
  lastEventId: string;
}

/**
 * Sessions to reattach on page load: in flight, with a run id, and not already attempted this page load.
 * `forced` are sessions the user asked to reconnect (Try again): an interrupted session that lost its connection
 * is followed again, because the run may still be going. A session the server said is gone is never forced.
 */
export function selectReattachCandidates(
  sessions: CodeSpaceAgentSession[],
  attempted: ReadonlySet<string>,
  forced: ReadonlySet<string> = new Set(),
): ReattachCandidate[] {
  const candidates: ReattachCandidate[] = [];
  for (const session of sessions) {
    const retry = forced.has(session.id) && session.status === 'interrupted' && session.connectionLost === true && !session.archived;
    if ((attempted.has(session.id) && !retry) || (!retry && !isInFlightSession(session))) continue;
    const runId = latestRunId(session);
    if (!runId) continue;
    const cursor = session.runCursor?.runId === runId ? session.runCursor.sequence : 0;
    candidates.push({ session, runId, lastEventId: String(Math.max(0, cursor)) });
  }
  return candidates;
}

/** In flight but with no run id: the page unloaded before run.created was stored, so there is nothing to follow. */
export function selectOrphanedInFlightSessions(sessions: CodeSpaceAgentSession[], attempted: ReadonlySet<string>): CodeSpaceAgentSession[] {
  return sessions.filter((session) => !attempted.has(session.id) && isInFlightSession(session) && !latestRunId(session));
}

/** Sessions whose goal was still being worked on when their run was lost: the server starts it again under a new run id. */
export function selectLostGoalSessions(sessions: CodeSpaceAgentSession[]): CodeSpaceAgentSession[] {
  return sessions.filter((session) => !session.archived && session.status === 'interrupted' && session.runInfo?.goal?.status === 'active');
}

/** The next run each settled conversation went on to from a phone or by email. One at a time, so every answer shows in order. */
export function selectAwayRuns(sessions: CodeSpaceAgentSession[], away: AwayRun[]): Array<{ session: CodeSpaceAgentSession; run: AwayRun }> {
  return sessions.flatMap((session) => {
    if (session.archived || isInFlightSession(session)) return [];
    const latest = latestRunId(session);
    const followed = session.runCursor?.runId === latest ? session.runCursor.sequence : 0;
    const run = away.find((item) => item.sessionId === session.id && item.fromRunId === latest && (!item.decision || (session.diffConfirmation?.runId === latest && (item.sequence ?? 0) > followed)));
    return run ? [{ session, run }] : [];
  });
}

/** The conversation with what the person sent from away added, following the run it started. */
export function withAwayRun(session: CodeSpaceAgentSession, run: AwayRun): CodeSpaceAgentSession {
  if (run.decision) {
    // The same run goes on. Kept files leave the waiting list one by one, as the server says they are written.
    return {
      ...session,
      status: 'checking',
      messages: [...session.messages, { id: `away-${run.runId}-${run.sequence}`, role: 'system', content: run.text, createdAt: run.startedAt, metadata: { notice: true } }],
      diffConfirmation: undefined,
      ...(run.decision === 'cancel' ? { pendingPanelDiffs: [] } : {}),
      connectionLost: undefined,
      followRunId: run.runId,
      runCursor: { runId: run.runId, sequence: run.sequence ?? 0 },
      updatedAt: Date.now(),
    };
  }
  if (run.restarted) {
    // The same work goes on: what it has shown so far stays, and the notices that it stopped are no longer true.
    const asked = session.messages.findLastIndex((message) => message.role === 'user');
    const said = session.messages.filter((message, index) => index < asked || message.role !== 'system' || !message.content.startsWith('⚠'));
    return {
      ...session,
      status: 'running',
      messages: [...said, { id: `away-${run.runId}`, role: 'system', content: run.text, createdAt: run.startedAt, metadata: { notice: true } }],
      connectionLost: undefined,
      followRunId: run.runId,
      runCursor: { runId: run.runId, sequence: 0 },
      updatedAt: Date.now(),
    };
  }
  // The person went back to an earlier message from away: what came after it leaves this page too.
  const cut = run.wentBackTo ? session.messages.findIndex((message) => message.role === 'user' && message.metadata?.runId === run.wentBackTo) : -1;
  const before = cut >= 0 ? rewoundSession(session, cut) : session;
  return {
    ...before,
    status: 'running',
    messages: [...before.messages, { id: `away-${run.runId}`, role: 'user', content: run.text, createdAt: run.startedAt, metadata: { runId: run.runId } }],
    toolCallCount: 0,
    clarifyingQuestions: [],
    clarifyingQuestionAnswers: {},
    runFeed: [],
    coverageLedger: undefined,
    runInfo: undefined,
    planMarkdown: session.planMarkdown && extractBuildPlanPath(run.text) === session.planMarkdown.filePath ? { ...session.planMarkdown, buildStatus: 'running' } : session.planMarkdown,
    connectionLost: undefined,
    runtimePhase: undefined,
    followRunId: run.runId,
    runCursor: { runId: run.runId, sequence: 0 },
    updatedAt: Date.now(),
  };
}
