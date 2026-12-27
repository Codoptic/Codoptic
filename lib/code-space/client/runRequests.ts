import { fetchWithTimeout, isAbortError, type FetchWithTimeoutInit } from './fetchWithTimeout';
import { describeNetworkError } from './networkError';
import type { RunGoal } from '../runInfo';

type Fetcher = (input: RequestInfo | URL, init?: FetchWithTimeoutInit) => Promise<Response>;

export interface RequestOutcome {
  ok: boolean;
  error?: string;
  /** The server's id for a message it queued, so the page can edit or remove it while it waits. */
  messageId?: string;
  /** The server says the message is gone: the run already read it, or the run ended. */
  gone?: boolean;
  /** The run is stopped at an approval, so it reads a queued message only after the user answers that card. */
  waitingForApproval?: boolean;
}

async function describeFailure(response: Response, fallback: string): Promise<string> {
  try {
    const payload = (await response.clone().json()) as { error?: unknown };
    const error = payload.error;
    if (typeof error === 'string' && error.trim()) return error;
    if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
      return (error as { message: string }).message;
    }
  } catch {
    // Not JSON; fall through.
  }
  return `${fallback} (HTTP ${response.status}).`;
}

/** Steer / queue a message into a live run. Resolves ok=false (never throws) so the UI can restore the draft. */
export async function sendSteerRequest(
  runId: string,
  text: string,
  mode: 'queue' | 'steer' | 'interrupt',
  fetcher: Fetcher = fetchWithTimeout,
): Promise<RequestOutcome> {
  try {
    const response = await fetcher(`/api/code-space/runs/${encodeURIComponent(runId)}/steer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, mode }),
    });
    if (!response.ok) return { ok: false, error: await describeFailure(response, 'The agent did not accept the message') };
    const { messageId, waitingForApproval } = await steerReply(response);
    return { ok: true, ...(messageId ? { messageId } : {}), ...(waitingForApproval ? { waitingForApproval: true } : {}) };
  } catch (error) {
    return { ok: false, error: describeNetworkError(error) };
  }
}

async function steerReply(response: Response): Promise<{ messageId?: string; waitingForApproval?: boolean }> {
  try {
    const payload = (await response.clone().json()) as { message?: { id?: unknown }; waitingForApproval?: unknown };
    return {
      messageId: typeof payload.message?.id === 'string' ? payload.message.id : undefined,
      waitingForApproval: payload.waitingForApproval === true,
    };
  } catch {
    return {};
  }
}

function queuedMessageUrl(runId: string, messageId: string): string {
  return `/api/code-space/runs/${encodeURIComponent(runId)}/steer/${encodeURIComponent(messageId)}`;
}

/** Change the text of a queued message before the run reads it. `gone` is set when it was already read. */
export async function editQueuedMessageRequest(runId: string, messageId: string, text: string, fetcher: Fetcher = fetchWithTimeout): Promise<RequestOutcome> {
  try {
    const response = await fetcher(queuedMessageUrl(runId, messageId), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (response.status === 404) return { ok: false, gone: true, error: await describeFailure(response, 'The message was already read') };
    if (!response.ok) return { ok: false, error: await describeFailure(response, 'The message could not be changed') };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: describeNetworkError(error) };
  }
}

/** Take a queued message back before the run reads it. `gone` is set when it was already read. */
export async function removeQueuedMessageRequest(runId: string, messageId: string, fetcher: Fetcher = fetchWithTimeout): Promise<RequestOutcome> {
  try {
    const response = await fetcher(queuedMessageUrl(runId, messageId), { method: 'DELETE' });
    if (response.status === 404) return { ok: false, gone: true, error: await describeFailure(response, 'The message was already read') };
    if (!response.ok) return { ok: false, error: await describeFailure(response, 'The message could not be removed') };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: describeNetworkError(error) };
  }
}

/** Cancel a run on the server. Callers still stop reading the stream when this fails. */
export async function sendCancelRequest(runId: string, fetcher: Fetcher = fetchWithTimeout): Promise<RequestOutcome> {
  try {
    const response = await fetcher(`/api/code-space/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST', timeoutMs: 10_000 });
    if (!response.ok) return { ok: false, error: await describeFailure(response, 'The server did not confirm the cancellation') };
    return { ok: true };
  } catch (error) {
    if (isAbortError(error)) return { ok: false, error: 'The cancel request was interrupted.' };
    return { ok: false, error: describeNetworkError(error) };
  }
}

/**
 * Restore the files a run changed. Edit-prompt rewind must not drop chat history unless this
 * succeeded, otherwise the chat says the change never happened while the files still carry it.
 */
export async function restoreCheckpointForRun(runId: string, fetcher: Fetcher = fetchWithTimeout): Promise<RequestOutcome> {
  try {
    const response = await fetcher(`/api/code-space/checkpoints/by-run/${encodeURIComponent(runId)}/restore`, { method: 'POST' });
    // A run that recorded nothing has nothing to undo, so the rewind may proceed. Only the server's own word for it counts: a 404 for a
    // snapshot it cannot reach leaves the files changed, and the chat must not claim otherwise (QA pass 3 QA-03).
    if (response.status === 404 && (await response.clone().json().then((body: { nothingToRestore?: unknown }) => body?.nothingToRestore === true, () => false))) return { ok: true };
    if (!response.ok) return { ok: false, error: await describeFailure(response, 'Could not restore the checkpoint for this prompt') };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: describeNetworkError(error) };
  }
}

export function runStreamUrl(runId: string): string {
  return `/api/code-space/runs/${encodeURIComponent(runId)}/stream`;
}

export interface ActiveRunSummary {
  runId: string;
  /** The conversation's name, when the server gave one. */
  name?: string;
  projectName: string;
  headless: boolean;
  startedAt: number;
  attachedClients: number;
}

/** The runs holding a run slot on the server. Rejects on failure so the caller can show an error line. */
export async function fetchActiveRuns(fetcher: Fetcher = fetchWithTimeout): Promise<ActiveRunSummary[]> {
  const response = await fetcher('/api/code-space/runs/active', { timeoutMs: 10_000 });
  if (!response.ok) throw new Error(await describeFailure(response, 'Could not load the active runs'));
  const payload = (await response.json()) as { runs?: ActiveRunSummary[] };
  return Array.isArray(payload.runs) ? payload.runs : [];
}

export interface AwayRun {
  sessionId: string;
  fromRunId: string;
  runId: string;
  text: string;
  startedAt: number;
  restarted?: boolean;
  decision?: 'confirm' | 'cancel';
  sequence?: number;
  /** The conversation went back to before this run's message first. */
  wentBackTo?: string;
}

/** Runs started from a phone or by email, or by a server that came back. Empty when the server cannot be reached: the page asks again later. */
export async function fetchAwayRuns(fetcher: Fetcher = fetchWithTimeout): Promise<AwayRun[]> {
  try {
    const response = await fetcher('/api/code-space/runs/away', { timeoutMs: 10_000 });
    const body = response.ok ? ((await response.json()) as { runs?: AwayRun[] }) : null;
    return Array.isArray(body?.runs) ? body.runs : [];
  } catch {
    return [];
  }
}

/** The session's goal as the server has it, or null when there is none or the server cannot be reached. */
export async function fetchGoal(sessionId: string, fetcher: Fetcher = fetchWithTimeout): Promise<RunGoal | null> {
  try {
    const response = await fetcher(`/api/code-space/goals/${encodeURIComponent(sessionId)}`, {});
    if (!response.ok) return null;
    return ((await response.json()) as { goal: RunGoal | null }).goal;
  } catch {
    return null;
  }
}
