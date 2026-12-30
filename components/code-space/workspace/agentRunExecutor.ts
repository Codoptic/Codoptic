import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { streamWithReconnect, type ReconnectPolicy } from '@/lib/code-space/client/streamReconnect';
import { isOffline, waitForOnline, waitForWake } from '@/lib/code-space/client/networkWake';
import { isAbortError } from '@/lib/code-space/client/fetchWithTimeout';
import { isNetworkFailure } from '@/lib/code-space/client/networkError';
import { handleAgentEvent, normalizeStreamPayload, type AgentEventDeps, type RunEventState } from './agentEvents';
import type { RunLifecycle } from './runLifecycle';
import { nowId } from './helpers';

export interface RunStreamLabels {
  noBody: string;
  aborted: string;
  endedWithoutTerminal: string;
}

export const AGENT_STREAM_LABELS: RunStreamLabels = {
  noBody: 'The agent stream did not return a response body.',
  aborted: 'The run was aborted.',
  endedWithoutTerminal: 'The agent stream ended without a terminal completion event.',
};

export const VALIDATION_STREAM_LABELS: RunStreamLabels = {
  noBody: 'The validation stream did not return a response body.',
  aborted: 'The validation stream was aborted before completion.',
  endedWithoutTerminal: 'The validation stream ended without a terminal completion event.',
};

export const INTERRUPTED_NOTICE = 'Run was interrupted; the server no longer has it.';
/** Every reconnect attempt failed, but the server never said it has lost the run: it may still be going. */
export const CONNECTION_LOST_NOTICE = 'Lost the connection to the task. It may still be running on the server. Press Try again to reconnect.';
export const REATTACH_EMPTY_REPLAY_MS = 5000;

/**
 * Reattach to a run that was in flight when the page unloaded. The server replays STRUCTURED events
 * after the cursor (run/plan/tool-approval lifecycle) and then keeps the stream open, so the terminal
 * event is what ends it. Text deltas and the final summary are not stored server-side and are not
 * replayed: the session keeps whatever prose was persisted before the reload.
 */
export interface ReattachOptions {
  /** Last stored event sequence for this run, or null when unknown (replays from the start). */
  initialLastEventId: string | null;
  /**
   * When nothing at all is replayed within this window and there was no cursor, the server does not
   * know the run (an unknown run id yields an empty, never-closing stream rather than a 404).
   */
  emptyReplayTimeoutMs?: number;
  abortCtrl: AbortController;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface ExecuteRunStreamParams {
  lifecycle: RunLifecycle;
  deps: AgentEventDeps;
  state: RunEventState;
  handler?: (event: AgentSSEEvent, deps: AgentEventDeps, state: RunEventState) => void;
  /** Starts the run (POST). Never retried. */
  openInitial?: (signal: AbortSignal) => Promise<Response>;
  /** Reattach mode: skips the POST and resumes straight away. */
  reattach?: ReattachOptions;
  /** Called with each structured event's server sequence so the session can persist a resume cursor. */
  onSequence?: (sequence: number, runId: string | undefined) => void;
  /** Resumes via GET /runs/{runId}/stream with the last seen event id. */
  openResume: (runId: string, lastEventId: string | null, signal: AbortSignal) => Promise<Response>;
  getRunId: () => string | null;
  signal: AbortSignal;
  readError: (response: Response) => Promise<string>;
  labels?: RunStreamLabels;
  /** Build runs report an abort as a failed build; plain runs say the run was aborted. */
  abortedBuildMessage?: string;
  policy?: ReconnectPolicy;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
  /** Browser wake and network signals; default to the real window events. */
  waitForWake?: (signal: AbortSignal) => Promise<void>;
  isOffline?: () => boolean;
  waitForOnline?: (signal: AbortSignal) => Promise<void>;
  /**
   * The first request failed before a run started: the message is kept, not sent. `offline` when the browser reports no
   * network; `unreachable` when the browser is online but Codoptic's server could not be reached.
   */
  onNotSent?: (info: { reason: 'offline' | 'unreachable' }) => void;
}

/** Drives one agent/validation stream to completion: reconnect on drop, classify the ending, settle the run. */
export async function executeRunStream(params: ExecuteRunStreamParams): Promise<void> {
  const { lifecycle, deps, state, signal } = params;
  const labels = params.labels ?? AGENT_STREAM_LABELS;
  const handler = params.handler ?? handleAgentEvent;
  const reattach = params.reattach;
  const setTimer = reattach?.setTimer ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const clearTimer = reattach?.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let emptyReplayTimedOut = false;
  let emptyTimer: unknown = null;
  const disarmEmptyTimer = () => {
    if (emptyTimer == null) return;
    clearTimer(emptyTimer);
    emptyTimer = null;
  };
  // Only a run with no stored cursor can be judged "unknown to the server" by silence: with a cursor,
  // silence is indistinguishable from a quiet live run.
  if (reattach && !reattach.initialLastEventId && reattach.emptyReplayTimeoutMs) {
    emptyTimer = setTimer(() => {
      emptyTimer = null;
      emptyReplayTimedOut = true;
      reattach.abortCtrl.abort();
    }, reattach.emptyReplayTimeoutMs);
  }
  try {
    const result = await streamWithReconnect({
      openInitial: params.openInitial ? () => params.openInitial!(signal) : undefined,
      resumeFirst: Boolean(reattach),
      initialLastEventId: reattach?.initialLastEventId ?? null,
      assertInitialOk: async (response) => {
        if (!response.ok) throw new Error(await params.readError(response));
        if (!response.body) throw new Error(labels.noBody);
      },
      openResume: (lastEventId) => params.openResume(params.getRunId() as string, lastEventId, signal),
      canResume: () => Boolean(params.getRunId()),
      isTerminal: () => lifecycle.terminalSeen,
      onEvent: (data, _frame, source) => {
        disarmEmptyTimer();
        if (!lifecycle.isCurrent()) return;
        const event = normalizeStreamPayload(data, source);
        // A live page has already shown a page event; its stored twin comes without a body and only moves the cursor on.
        if (event && !(event.type === 'structured_event' && event.event.type === 'page.event')) handler(event, deps, state);
        const stored = (source === 'resume' ? data : event?.type === 'structured_event' ? event.event : null) as { sequence?: unknown; runId?: string } | null;
        if (typeof stored?.sequence === 'number') params.onSequence?.(stored.sequence, stored.runId);
      },
      onMalformed: () => {
        state.malformedCount += 1;
      },
      onConnectionState: (connection) => lifecycle.setConnection(connection.kind === 'live' ? null : connection),
      signal,
      policy: params.policy,
      sleep: params.sleep,
      random: params.random,
      waitForWake: params.waitForWake ?? waitForWake,
      isOffline: params.isOffline ?? (() => isOffline()),
      waitForOnline: params.waitForOnline ?? waitForOnline,
    });
    if (result.outcome === 'resume_failed' && result.reason === 'unreachable' && lifecycle.isCurrent() && !lifecycle.terminalSeen) {
      // Every attempt failed to connect: the server did not say the run is gone, so it may still be going. Keep the
      // session reattachable (Try again) instead of reporting a failure.
      lifecycle.interruptRun(CONNECTION_LOST_NOTICE, { connectionLost: true });
    } else if (reattach && result.outcome === 'resume_failed' && lifecycle.isCurrent() && !lifecycle.terminalSeen) {
      // The server refused the run (unknown id, auth): it cannot be followed any more, so say so instead of
      // leaving the session looking live.
      lifecycle.interruptRun(INTERRUPTED_NOTICE);
    } else if (result.outcome === 'resume_failed' && lifecycle.isCurrent() && !lifecycle.terminalSeen) {
      const reason = result.lastError instanceof Error ? ` (${result.lastError.message})` : '';
      // The run may still be going on the server, so keep it reattachable (Try again) rather than a dead failure.
      lifecycle.interruptRun(
        `Lost the connection to the agent and could not reconnect after ${result.reconnectAttempts} attempt${result.reconnectAttempts === 1 ? '' : 's'}${reason}. The run may still be active on the server.`,
        { connectionLost: true },
      );
    }
  } catch (err) {
    if (lifecycle.cancelledByUser) {
      // A deliberate Stop surfaces as 'cancelled', never as a red error.
    } else if (emptyReplayTimedOut) {
      lifecycle.interruptRun(INTERRUPTED_NOTICE);
    } else if (isAbortError(err)) {
      if (lifecycle.isCurrent()) lifecycle.failRun(params.abortedBuildMessage ?? labels.aborted);
    } else if (err instanceof Error && !params.getRunId() && isNetworkFailure(err)) {
      // No run was made, so nothing was sent: the message is kept for a Retry, with no error line and no second send.
      // The conversation is not left as failed or blocked: it is simply idle again.
      const offline = (params.isOffline ?? (() => isOffline()))();
      lifecycle.markTerminal();
      params.onNotSent?.({ reason: offline ? 'offline' : 'unreachable' });
      lifecycle.settleRun();
    } else if (err instanceof Error) {
      lifecycle.failRun(err.message);
    }
  } finally {
    disarmEmptyTimer();
    lifecycle.clearWatchdog();
    state.finish();
    if (lifecycle.isCurrent()) {
      if (state.malformedCount > 0) {
        deps.appendSessionMessage(deps.sessionId, {
          id: nowId('msg'),
          role: 'system',
          content: `⚠ ${state.malformedCount} unreadable message${state.malformedCount === 1 ? '' : 's'} from the agent stream ${state.malformedCount === 1 ? 'was' : 'were'} skipped.`,
          createdAt: Date.now(),
        });
      }
      if (!lifecycle.terminalSeen && !lifecycle.failureRecorded && !lifecycle.cancelledByUser) {
        if (reattach) lifecycle.interruptRun(INTERRUPTED_NOTICE);
        else lifecycle.failRun(labels.endedWithoutTerminal);
      }
    }
    lifecycle.releaseOwnership();
  }
}
