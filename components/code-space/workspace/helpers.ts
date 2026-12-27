import type { ConversationState } from '@/lib/code-space/client/conversationStates';
import { DEFAULT_CODE_SPACE_AGENT_MODE, normalizeCodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceAgentSession, CodeSpaceSessionPendingDiff } from '@/lib/code-space/core';
import { splitUnifiedDiffIntoHunks, type CodeSpacePendingDiff } from '@/components/code-space/diffHunks';


export function statusForRuntimePhase(
  phase: string | undefined,
  fallback: CodeSpaceAgentSession['status'],
): CodeSpaceAgentSession['status'] {
  if (phase === 'awaiting_patch_review' || phase === 'awaiting_diff_confirmation') return 'waiting_review';
  if (phase === 'diff_review_emitted') return 'reviewing';
  if (phase === 'validating' || phase === 'repairing') return 'checking';
  if (phase === 'needs_review') return 'needs_review';
  if (phase === 'verified') return 'verified';
  return fallback;
}

export function nowId(prefix: string): string {
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
}

export function buildPendingDiffFromEvent(event: {
  diffId: string;
  filePath: string;
  oldContent: string;
  newContent: string;
  deleted?: boolean;
  explanation?: string;
  unifiedDiff?: string;
}): CodeSpacePendingDiff {
  return {
    diffId: event.diffId,
    filePath: event.filePath,
    oldContent: event.oldContent,
    newContent: event.newContent,
    deleted: event.deleted,
    explanation: event.explanation,
    unifiedDiff: event.unifiedDiff,
    hunks: splitUnifiedDiffIntoHunks(event.unifiedDiff, event.oldContent, event.newContent),
    hunkStatus: {},
  };
}

export function toSessionPendingDiff(diff: CodeSpacePendingDiff): CodeSpaceSessionPendingDiff {
  return {
    diffId: diff.diffId,
    filePath: diff.filePath,
    oldContent: diff.oldContent,
    newContent: diff.newContent,
    deleted: diff.deleted,
    explanation: diff.explanation,
    unifiedDiff: diff.unifiedDiff,
    hunks: diff.hunks,
    hunkStatus: diff.hunkStatus,
  };
}

export function fromSessionPendingDiff(diff: CodeSpaceSessionPendingDiff): CodeSpacePendingDiff {
  return {
    diffId: diff.diffId,
    filePath: diff.filePath,
    oldContent: diff.oldContent,
    newContent: diff.newContent,
    deleted: diff.deleted,
    explanation: diff.explanation,
    unifiedDiff: diff.unifiedDiff,
    hunks: diff.hunks,
    hunkStatus: diff.hunkStatus,
  };
}

export function extractChangedLineNumbers(unifiedDiff?: string): number[] {
  if (!unifiedDiff) return [];
  const lines = unifiedDiff.split('\n');
  const changed = new Set<number>();
  let newLine = 0;
  for (const line of lines) {
    if (line.startsWith('@@')) {
      const match = line.match(/\+([0-9]+)(?:,([0-9]+))?/);
      if (!match) continue;
      newLine = Number.parseInt(match[1] ?? '1', 10);
      continue;
    }
    if (!newLine) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      changed.add(newLine);
      newLine += 1;
      continue;
    }
    if (line.startsWith('-') && !line.startsWith('---')) {
      continue;
    }
    newLine += 1;
  }
  return Array.from(changed.values()).sort((a, b) => a - b);
}

export function getApiKey(providerId: string): string {
  try {
    const stored = localStorage.getItem(`provider_config_${providerId}`);
    if (stored) return (JSON.parse(stored) as { apiKey?: string }).apiKey ?? '';
  } catch {
    // Ignore storage parse errors and fall back to empty string.
  }
  return '';
}

export async function readAgentErrorResponse(response: Response): Promise<string> {
  try {
    const payload = (await response.clone().json()) as { error?: unknown };
    if (typeof payload.error === 'string' && payload.error.trim()) return payload.error;
  } catch {
    // Fall through to text parsing.
  }
  const text = await response.text().catch(() => '');
  return text.trim() || `Agent request failed with HTTP ${response.status}.`;
}

export function projectNameFromPath(rootPath: string): string {
  return rootPath.replace(/\/+$/, '').split('/').pop() || rootPath;
}

export function dirname(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean);
  parts.pop();
  return parts.join('/');
}

export function basename(filePath: string): string {
  return filePath.split('/').pop() || filePath;
}

export function normalizeToPosix(filePath: string) {
  return filePath.replace(/\\/g, '/');
}

export function parentPath(filePath: string) {
  const normalized = normalizeToPosix(filePath).replace(/\/+$/, '');
  const hasLeadingSlash = normalized.startsWith('/');
  const segments = normalized.split('/').filter(Boolean);
  if (!segments.length) {
    return hasLeadingSlash ? '/' : '';
  }
  segments.pop();
  if (!segments.length) {
    return hasLeadingSlash ? '/' : '';
  }
  const joined = segments.join('/');
  return hasLeadingSlash ? `/${joined}` : joined;
}

export function joinPathSegments(parent: string, child: string) {
  const normalizedParent = normalizeToPosix(parent).replace(/\/+$/, '');
  const normalizedChild = normalizeToPosix(child).replace(/^\/+/, '');
  // The filesystem root strips down to '' above, so detect it from the raw value.
  if (normalizeToPosix(parent).startsWith('/') && !normalizedParent) {
    return `/${normalizedChild}`;
  }
  if (!normalizedParent || normalizedParent === '.') {
    return normalizedChild;
  }
  return `${normalizedParent}/${normalizedChild}`;
}

export function mergeById<T extends { id: string }>(current: T[], incoming: T[]): T[] {
  const existingIds = new Set(current.map((item) => item.id));
  const merged = [...current];
  for (const item of incoming) {
    if (!existingIds.has(item.id)) {
      merged.push(item);
      existingIds.add(item.id);
    }
  }
  return merged;
}

export function createSession(projectId: string | null, title = 'New coding session', mode: CodeSpaceAgentSession['mode'] = DEFAULT_CODE_SPACE_AGENT_MODE): CodeSpaceAgentSession {
  const ts = Date.now();
  return {
    id: nowId('session'),
    projectId,
    title,
    status: 'idle',
    mode: mode === 'fresh-start' ? 'fresh-start' : normalizeCodeSpaceAgentMode(mode),
    messages: [],
    toolCalls: [],
    plan: [],
    clarifyingQuestions: [],
    clarifyingQuestionAnswers: {},
    pendingPanelDiffs: [],
    todos: [],
    changesets: [],
    verificationResults: [],
    createdAt: ts,
    updatedAt: ts,
    archived: false,
    localCacheVersion: 1,
    toolBudget: 50,
    toolCallCount: 0,
    filesChanged: [],
    runFeed: [],
    patchHistory: [],
    agentChangesets: [],
  };
}

/** A conversation started from a phone, a schedule or another run, as this page keeps one. Its agent comes along: without it, the next message went to Codoptic's own. */
export function sessionFromElsewhere(state: ConversationState, projectId: string): CodeSpaceAgentSession {
  return {
    ...createSession(projectId, state.title, state.mode === 'ask' || state.mode === 'plan' ? state.mode : 'code'),
    id: state.sessionId, createdAt: state.startedAt, status: 'running', followRunId: state.runId, runCursor: { runId: state.runId, sequence: 0 },
    ...(state.agent ? { agent: { id: state.agent } } : {}),
    messages: [{ id: `elsewhere-${state.runId}`, role: 'user', content: state.request, createdAt: state.startedAt, metadata: { runId: state.runId } }],
  };
}
