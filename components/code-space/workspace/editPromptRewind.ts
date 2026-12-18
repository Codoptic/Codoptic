import type { CodeSpaceAgentSession } from '@/lib/code-space/core';

export type EditPromptRewindResult =
  | { status: 'rewound'; draft: string; session: CodeSpaceAgentSession }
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

/**
 * Edit-prompt rewind: restore the run's files first, and only cut the chat back when that worked.
 * Truncating anyway would leave a transcript claiming a change was undone while the files still
 * carry it. `getLatest` re-reads the session after the await because it may have moved on.
 */
export async function performEditPromptRewind(args: {
  session: CodeSpaceAgentSession;
  messageId: string;
  restoreCheckpoint: (runId: string) => Promise<{ ok: boolean; error?: string }>;
  getLatest: (sessionId: string) => CodeSpaceAgentSession | undefined;
  now?: number;
}): Promise<EditPromptRewindResult> {
  const message = args.session.messages.find((entry) => entry.id === args.messageId && entry.role === 'user');
  if (!message) return { status: 'skipped' };

  const runId = message.metadata?.runId;
  if (runId) {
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
  return { status: 'rewound', draft: message.content, session: rewoundSession(latest, messageIndex, args.now) };
}
