import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { streamWithReconnect, type ReconnectPolicy } from '@/lib/code-space/client/streamReconnect';
import { isAbortError } from '@/lib/code-space/client/fetchWithTimeout';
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

export interface ExecuteRunStreamParams {
  lifecycle: RunLifecycle;
  deps: AgentEventDeps;
  state: RunEventState;
  handler?: (event: AgentSSEEvent, deps: AgentEventDeps, state: RunEventState) => void;
  /** Starts the run (POST). Never retried. */
  openInitial: (signal: AbortSignal) => Promise<Response>;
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
}

/** Drives one agent/validation stream to completion: reconnect on drop, classify the ending, settle the run. */
export async function executeRunStream(params: ExecuteRunStreamParams): Promise<void> {
  const { lifecycle, deps, state, signal } = params;
  const labels = params.labels ?? AGENT_STREAM_LABELS;
  const handler = params.handler ?? handleAgentEvent;
  try {
    const result = await streamWithReconnect({
      openInitial: () => params.openInitial(signal),
      assertInitialOk: async (response) => {
        if (!response.ok) throw new Error(await params.readError(response));
        if (!response.body) throw new Error(labels.noBody);
      },
      openResume: (lastEventId) => params.openResume(params.getRunId() as string, lastEventId, signal),
      canResume: () => Boolean(params.getRunId()),
      isTerminal: () => lifecycle.terminalSeen,
      onEvent: (data, _frame, source) => {
        if (!lifecycle.isCurrent()) return;
        const event = normalizeStreamPayload(data, source);
        if (event) handler(event, deps, state);
      },
      onMalformed: () => {
        state.malformedCount += 1;
      },
      onConnectionState: (connection) => lifecycle.setConnection(connection.kind === 'live' ? null : connection),
      signal,
      policy: params.policy,
      sleep: params.sleep,
      random: params.random,
    });
    if (result.outcome === 'resume_failed' && lifecycle.isCurrent() && !lifecycle.terminalSeen) {
      const reason = result.lastError instanceof Error ? ` (${result.lastError.message})` : '';
      lifecycle.failRun(
        `Lost the connection to the agent and could not reconnect after ${result.reconnectAttempts} attempt${result.reconnectAttempts === 1 ? '' : 's'}${reason}. The run may still be active on the server.`,
      );
    }
  } catch (err) {
    if (lifecycle.cancelledByUser) {
      // A deliberate Stop surfaces as 'cancelled', never as a red error.
    } else if (isAbortError(err)) {
      if (lifecycle.isCurrent()) lifecycle.failRun(params.abortedBuildMessage ?? labels.aborted);
    } else if (err instanceof Error) {
      lifecycle.failRun(err.message);
    }
  } finally {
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
        lifecycle.failRun(labels.endedWithoutTerminal);
      }
    }
    lifecycle.releaseOwnership();
  }
}
