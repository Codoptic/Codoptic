/** What the Runs page reads and sends. The shapes are the server records, less what only the server needs. */
import { readCodeSpaceProjects } from '@/lib/code-space/persistence';
import type { WakeView } from '@/lib/code-space/runtime/wakes/store';
import type { ProviderId } from '@/lib/agent/providers/types';
import { fetchWithTimeout } from '@/lib/code-space/client/fetchWithTimeout';

export type RunState = 'working' | 'waiting' | 'queued' | 'blocked' | 'done' | 'failed' | 'stopped' | 'interrupted' | 'asleep';

export interface Approval {
  id: string;
  tool: string;
  input: string;
  /** What "for this run" would cover: this website, this exact action, or nothing. */
  forRun: 'site' | 'action' | 'no';
  /** macOS has to be set up first, from the conversation in Code. */
  atMac: boolean;
}

export interface BoardRun {
  runId: string;
  sessionId: string;
  projectRoot: string;
  projectName: string;
  /** The conversation's name: the one the person gave it, else what it was first asked. */
  name?: string;
  /** What this run was asked: its request's first line. */
  title: string;
  mode: string;
  state: RunState;
  /** It ended, but not all of its own checks passed. */
  needsLook?: boolean;
  note?: string;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  model?: string;
  tokens: number;
  turns: number;
  filesChanged?: number;
  comparisonId?: string;
  live: boolean;
  /** Its conversation carried on in a later run. */
  wentOn?: boolean;
  /** An improve round's run: the goal it belongs to, and its round number (V2 point 5). */
  improveGoal?: string;
  round?: number;
  /** It sleeps, and this is what wakes it. */
  wake?: WakeView;
  approvals: Approval[];
}

export interface ComparisonTry {
  index: number;
  providerId: string;
  model: string;
  state: 'queued' | 'working' | 'done' | 'failed' | 'stopped';
  files: Array<{ path: string; added: number; removed: number }>;
  verified: boolean;
  summary?: string;
  error?: string;
}

/** How the evidence chose among the tries, shown in one or two plain sentences. */
export interface ComparisonChoice {
  winner?: number;
  best?: number;
  reason: string;
  judged: 'consistent' | 'ignored' | 'not_asked';
  ranking: Array<{ index: number; passes: boolean; reasons: string[] }>;
  notes: string[];
  keptBy?: 'automatic' | 'you';
  keepProblem?: string;
}

export interface BoardComparison {
  id: string;
  projectName: string;
  task: string;
  createdAt: number;
  tries: ComparisonTry[];
  /** 'auto': the evidence chose; 'manual': the person keeps one. */
  choose?: 'manual' | 'auto';
  choice?: ComparisonChoice;
  kept?: number;
  discarded?: boolean;
}

export interface Finding {
  title: string;
  problem: string;
  severity: 'high' | 'medium' | 'low';
  file: string;
  line: number;
  suggestion?: string;
  ruling: 'real' | 'dismissed' | 'unchecked';
  reason?: string;
  /** Unticked for Fix: a nit or a ruled-out finding starts so. */
  unticked?: boolean;
  fixStatus?: 'fixed' | 'not_fixed' | 'already_fine';
  fixReason?: string;
  evidence?: string;
  part?: string;
  key?: string;
  dismissed?: { reason: string; at: number };
  change?: 'new' | 'still';
}

export interface BoardReview {
  id: string;
  projectName: string;
  title: string;
  url?: string;
  state: 'working' | 'done' | 'failed' | 'stopped';
  stage: string;
  createdAt: number;
  files: string[];
  notReviewed: string[];
  reviewers: { asked: number; answered: number };
  findings: Finding[];
  error?: string;
  fix?: { state: 'working' | 'done' | 'failed'; error?: string; indexes: number[]; runId?: string; sessionId?: string };
  /** The conversation the review was started from. */
  sessionId?: string;
  audit?: AuditView;
}

export interface AuditView {
  scope: string[];
  parts: Array<{ id: string; name: string; state: 'waiting' | 'working' | 'done' | 'failed'; files: number; note?: string }>;
  notLookedAt: string[];
  gone: Array<{ key: string; title: string; file: string; severity: 'high' | 'medium' | 'low'; part?: string }>;
}

export interface Board {
  runs: BoardRun[];
  comparisons: BoardComparison[];
  reviews: BoardReview[];
  slots: { used: number; limit: number | null };
}

export interface ProjectChoice { id: string; name: string; rootPath: string }

export interface ModelChoice { providerId: ProviderId; model: string; apiKey?: string; endpoint?: string }

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };

async function call<T>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Outcome<T>> {
  try {
    const response = await fetchWithTimeout(url, { timeoutMs: 20_000, ...init });
    const data = (await response.json().catch(() => null)) as (T & { error?: unknown }) | null;
    if (!response.ok || data === null) {
      const error = data && typeof data.error === 'string' ? data.error : `The server answered ${response.status}.`;
      return { ok: false, error };
    }
    return { ok: true, value: data };
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.name === 'FetchTimeoutError' ? 'The server took too long to answer.' : 'The server could not be reached. Check that it is still running.' };
  }
}

const post = (body?: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body ?? {}),
});

const id = encodeURIComponent;

export const readBoard = () => call<Board>('/api/code-space/board');
/**
 * The projects a person can pick here. Opening one in Code Space keeps it in this browser, so those come first; the server
 * lists the ones added through the API. Asking only the server left this page empty for everyone who opened a folder.
 */
export async function readProjects(): Promise<ProjectChoice[]> {
  const [opened, listed] = await Promise.all([readCodeSpaceProjects(), call<{ projects: ProjectChoice[] }>('/api/code-space/projects')]);
  const byRoot = new Map<string, ProjectChoice>();
  for (const { id, name, rootPath } of [...opened.sort((a, b) => b.updatedAt - a.updatedAt), ...(listed.ok ? listed.value.projects : [])]) {
    if (rootPath && !byRoot.has(rootPath)) byRoot.set(rootPath, { id, name, rootPath });
  }
  return [...byRoot.values()];
}
export const approveCall = (callId: string, scope: 'once' | 'session') => call(`/api/code-space/tool-calls/${id(callId)}/approve`, post({ scope }));
export const refuseCall = (callId: string) => call(`/api/code-space/tool-calls/${id(callId)}/reject`, post({ reason: 'Refused on the Runs page' }));
export const stopRun = (runId: string) => call(`/api/code-space/runs/${id(runId)}/cancel`, post());
export const changeWake = (sessionId: string, action: 'wake' | 'cancel') => call('/api/code-space/wakes', post({ sessionId, do: action }));
export const startReview = (body: { projectRoot: string; projectName: string; source: unknown; model: ModelChoice; focus?: 'security'; fix?: true; sessionId?: string; autonomy?: 'suggest_only' | 'auto_safe_tools' }) => call<{ id: string }>('/api/code-space/reviews', { ...post(body), timeoutMs: 120_000 });
export const stopReview = (reviewId: string) => call(`/api/code-space/reviews/${id(reviewId)}`, { method: 'DELETE' });
/** Starts one coding run that fixes the findings left ticked. */
export const startReviewFix = (reviewId: string) => call<{ runId: string }>(`/api/code-space/reviews/${id(reviewId)}`, { ...post({ fix: true }) });
/** Starts a security audit of the project, or of the folders named in it. */
export const startAudit = (body: { projectRoot: string; projectName: string; scope: string[]; model: ModelChoice }) => call<{ id: string }>('/api/code-space/audits', { ...post(body), timeoutMs: 120_000 });
/** Carries a stopped or interrupted audit on from the parts it has not finished. */
export const resumeAudit = (reviewId: string, model: ModelChoice) => call<{ id: string }>(`/api/code-space/reviews/${id(reviewId)}`, { ...post({ resume: true, model }) });
/** Dismisses one finding of an audit, with the reason. It stays dismissed for the next audit of the project. */
export const dismissAuditFinding = (reviewId: string, finding: number, reason: string) => call(`/api/code-space/reviews/${id(reviewId)}`, { ...post({ dismiss: finding, reason }) });
/** Brings back a finding that was dismissed in an audit. */
export const restoreAuditFinding = (reviewId: string, finding: number) => call(`/api/code-space/reviews/${id(reviewId)}`, { ...post({ restore: finding }) });
/** Deletes a review or audit that is not running. */
export const deleteReview = (reviewId: string) => call(`/api/code-space/reviews/${id(reviewId)}`, { ...post({ delete: true }) });
/** Ticks or unticks one finding for Fix, by its place in the list. */
export const setReviewTicked = (reviewId: string, finding: number, ticked: boolean) => call(`/api/code-space/reviews/${id(reviewId)}`, { ...post({ finding, ticked }) });
export const startComparison = (body: { projectRoot: string; projectName: string; task: string; models: ModelChoice[]; autonomy?: string; choose?: 'manual' | 'auto' }) => call<{ id: string }>('/api/code-space/comparisons', { ...post(body), timeoutMs: 120_000 });
export const readTryDiff = (comparisonId: string, index: number) => call<{ diff: string; cut: boolean }>(`/api/code-space/comparisons/${id(comparisonId)}?try=${index}`);
export const actOnComparison = (comparisonId: string, body: { action: 'stop' } | { action: 'discard' } | { action: 'keep'; try: number } | { action: 'switch'; try: number }) => call(`/api/code-space/comparisons/${id(comparisonId)}`, post(body));
