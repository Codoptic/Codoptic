import type { MutableRefObject } from 'react';
import type { CodeSpaceAgentSession, CodeSpaceMessage } from '@/lib/code-space/core';
import type { StreamConnectionState } from '@/lib/code-space/client/streamReconnect';
import { applyRunCancelled, applyRunInterrupted } from './agentEvents';
import { nowId } from './helpers';

export interface RunOwnershipRefs {
  token: MutableRefObject<string | null>;
  sessionId: MutableRefObject<string | null>;
  abort: MutableRefObject<AbortController | null>;
}

export interface RunLifecycleOptions {
  token: string;
  sessionId: string;
  abortCtrl: AbortController;
  refs: RunOwnershipRefs;
  setAgentRunning: (running: boolean) => void;
  setConnection: (state: StreamConnectionState | null) => void;
  patchSession: (sessionId: string, updater: (session: CodeSpaceAgentSession) => CodeSpaceAgentSession) => void;
  appendSessionMessage: (sessionId: string, message: { id: string; role: CodeSpaceMessage['role']; content: string; createdAt: number; metadata?: CodeSpaceMessage['metadata'] }) => void;
  /** Set for plan builds: enables the watchdog and plan build status updates. */
  buildPlanPath?: string | null;
  watchdogMs?: number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Run-token ownership plus the failure/settle bookkeeping shared by the agent run and the
 * validation phase. Only the run holding the current token may mutate UI state, so a stale stream
 * (cancelled, superseded by a new run) cannot flip `agentRunning` or write failure messages.
 */
export interface RunLifecycle {
  readonly token: string;
  readonly terminalSeen: boolean;
  readonly failureRecorded: boolean;
  readonly cancelledByUser: boolean;
  isCurrent: () => boolean;
  markTerminal: () => void;
  failRun: (message: string, options?: { buildFailed?: boolean; offerOwnCopy?: boolean }) => void;
  /** A reattached run the server no longer has: a clear non-running state, never a stale 'running'. */
  interruptRun: (message: string, options?: { connectionLost?: boolean }) => void;
  setPlanBuildStatus: (status: 'available' | 'running' | 'completed' | 'failed') => void;
  setConnection: (state: StreamConnectionState | null) => void;
  armWatchdog: () => void;
  clearWatchdog: () => void;
  /** Mark that the user pressed Stop so the resulting abort is not reported as an error. */
  markCancelledByUser: () => void;
  /** Record the 'cancelled' status after a user stop (no-op if the run already ended). */
  finishCancelled: () => void;
  settleRun: () => void;
  releaseOwnership: () => boolean;
}

export function createRunLifecycle(options: RunLifecycleOptions): RunLifecycle {
  const { token, sessionId, abortCtrl, refs, buildPlanPath = null } = options;
  const setTimer = options.setTimer ?? ((cb, ms) => window.setTimeout(cb, ms));
  const clearTimer = options.clearTimer ?? ((handle) => window.clearTimeout(handle as number));
  let terminalSeen = false;
  let failureRecorded = false;
  let cancelledByUser = false;
  let watchdog: unknown = null;

  const isCurrent = () => refs.token.current === token;

  const lifecycle: RunLifecycle = {
    token,
    get terminalSeen() {
      return terminalSeen;
    },
    get failureRecorded() {
      return failureRecorded;
    },
    get cancelledByUser() {
      return cancelledByUser;
    },
    isCurrent,
    markTerminal() {
      terminalSeen = true;
      lifecycle.clearWatchdog();
    },
    setConnection(state) {
      if (isCurrent()) options.setConnection(state);
    },
    setPlanBuildStatus(buildStatus) {
      if (!buildPlanPath || !isCurrent()) return;
      options.patchSession(sessionId, (current) => {
        if (!current.planMarkdown || current.planMarkdown.filePath !== buildPlanPath) return current;
        return { ...current, planMarkdown: { ...current.planMarkdown, buildStatus }, updatedAt: Date.now() };
      });
    },
    failRun(message, failOptions = {}) {
      if (!isCurrent() || failureRecorded) return;
      failureRecorded = true;
      if (message) {
        options.appendSessionMessage(sessionId, { id: nowId('msg'), role: 'system', content: `⚠ ${message}`, createdAt: Date.now(), ...(failOptions.offerOwnCopy ? { metadata: { offerOwnCopy: true } } : {}) });
      }
      options.patchSession(sessionId, (current) => ({ ...current, status: 'blocked', updatedAt: Date.now() }));
      if (buildPlanPath && failOptions.buildFailed !== false) lifecycle.setPlanBuildStatus('failed');
    },
    interruptRun(message, interruptOptions) {
      if (!isCurrent() || failureRecorded || terminalSeen) return;
      failureRecorded = true;
      options.appendSessionMessage(sessionId, { id: nowId('msg'), role: 'system', content: `⚠ ${message}`, createdAt: Date.now() });
      options.patchSession(sessionId, (current) => applyRunInterrupted(current, interruptOptions));
      if (buildPlanPath) lifecycle.setPlanBuildStatus('available');
    },
    armWatchdog() {
      if (!buildPlanPath || !options.watchdogMs) return;
      watchdog = setTimer(() => {
        watchdog = null;
        if (!isCurrent() || terminalSeen) return;
        terminalSeen = true;
        abortCtrl.abort();
        lifecycle.failRun('Build timed out before it produced a terminal event.');
        lifecycle.settleRun();
      }, options.watchdogMs);
    },
    clearWatchdog() {
      if (watchdog == null) return;
      clearTimer(watchdog);
      watchdog = null;
    },
    markCancelledByUser() {
      cancelledByUser = true;
      lifecycle.clearWatchdog();
    },
    finishCancelled() {
      if (!isCurrent() || terminalSeen || failureRecorded) return;
      terminalSeen = true;
      applyRunCancelled({ patchSession: options.patchSession, sessionId });
      lifecycle.setPlanBuildStatus('available');
      lifecycle.settleRun();
    },
    releaseOwnership() {
      if (!isCurrent()) return false;
      refs.token.current = null;
      refs.sessionId.current = null;
      if (refs.abort.current === abortCtrl) refs.abort.current = null;
      options.setAgentRunning(false);
      options.setConnection(null);
      return true;
    },
    settleRun() {
      lifecycle.clearWatchdog();
      lifecycle.releaseOwnership();
    },
  };
  return lifecycle;
}
