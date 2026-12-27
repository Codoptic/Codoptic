import type { CodeSpaceAgentSession } from '@/lib/code-space/core';

export type EditPromptRewindResult =
  | { status: 'rewound'; draft: string; session: CodeSpaceAgentSession; /** Files left as they are, to tell the person. */ notice?: string }
  | { status: 'failed'; error: string }
  | { status: 'skipped' };

/** The session as it looks right after the chat is cut back to just before `messageIndex`. */
export function rewoundSession(session: CodeSpaceAgentSession, messageIndex: number, now = Date.now()): CodeSpaceAgentSession {
  return {
    ...session,
    messages: session.messages.slice(0, messageIndex),
    toolCalls: [],
    plan: [],
    clarifyingQuestions: [],
    clarifyingQuestionAnswers: {},
    pendingPanelDiffs: [],
    diffConfirmation: undefined,
    todos: [],
    verificationResults: [],
    filesChanged: [],
    runFeed: [],
    patchHistory: [],
    coverageLedger: undefined,
    agentChangesets: [],
    planMarkdown: undefined,
    status: 'idle',
    runtimePhase: undefined,
    runtimeStatus: undefined,
    updatedAt: now,
  };
}

export type ServerRewind = { ok: true; skipped: string[] } | { ok: false; reason: string; noRecord?: boolean };

/** Asks the server to put the files back and cut the agent's own memory before the user message `ordinal`, both or neither. */
export async function rewindOnServer(sessionId: string, ordinal: number): Promise<ServerRewind> {
  try {
    const response = await fetch(`/api/code-space/sessions/${encodeURIComponent(sessionId)}/rewind`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ordinal }) });
    const body = (await response.json().catch(() => null)) as { ok?: boolean; reason?: string; error?: string; noRecord?: boolean; skipped?: string[] } | null;
    if (response.ok && body?.ok) return { ok: true, skipped: body.skipped ?? [] };
    return { ok: false, reason: body?.reason ?? body?.error ?? 'The conversation could not be taken back.', noRecord: body?.noRecord };
  } catch {
    return { ok: false, reason: 'Codoptic did not answer. Try again.' };
  }
}

/**
 * Edit-prompt rewind: restore the run's files first, and only cut the chat back when that worked.
 * Truncating anyway would leave a transcript claiming a change was undone while the files still
 * carry it. `getLatest` re-reads the session after the await because it may have moved on.
 */
export async function performEditPromptRewind(args: {
  session: CodeSpaceAgentSession;
  messageId: string;
  /** Files and the agent's memory together, from what the server keeps on disk. */
  rewind: (ordinal: number) => Promise<ServerRewind>;
  /** For a message the server has no record of: the files of its run only. */
  restoreCheckpoint: (runId: string) => Promise<{ ok: boolean; error?: string }>;
  getLatest: (sessionId: string) => CodeSpaceAgentSession | undefined;
  now?: number;
}): Promise<EditPromptRewindResult> {
  const message = args.session.messages.find((entry) => entry.id === args.messageId && entry.role === 'user');
  if (!message) return { status: 'skipped' };

  const runId = message.metadata?.runId;
  let notice: string | undefined;
  const at = args.session.messages.indexOf(message);
  const server = await args.rewind(args.session.messages.slice(0, at + 1).filter((entry) => entry.role === 'user').length);
  if (server.ok) {
    if (server.skipped.length) notice = `These files were left as they are: ${server.skipped.slice(0, 5).join(', ')}${server.skipped.length > 5 ? ` and ${server.skipped.length - 5} more` : ''}.`;
  } else if (!server.noRecord) {
    return { status: 'failed', error: server.reason };
  } else if (runId) {
    const outcome = await args.restoreCheckpoint(runId);
    if (!outcome.ok) {
      return {
        status: 'failed',
        error: `Could not restore the files from this prompt, so the chat was left unchanged. ${outcome.error ?? ''}`.trim(),
      };
    }
  }

  const latest = args.getLatest(args.session.id);
  const messageIndex = latest?.messages.findIndex((entry) => entry.id === args.messageId) ?? -1;
  if (!latest || messageIndex < 0) return { status: 'skipped' };
  return { status: 'rewound', draft: message.content, session: rewoundSession(latest, messageIndex, args.now), ...(notice ? { notice } : {}) };
}
