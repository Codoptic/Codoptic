import type { ChatMessage } from '@/lib/agent/providers';
import { loadSessionThread, saveSessionThread, type SessionThread } from '../sessionThreadStore';
import type { AgentRuntimeRequest } from './schemas';

/**
 * The conversation of a session, shared by every mode. Code mode always kept one; Ask and Plan used to read only the new
 * message, so a terminal or editor follow-up ("What is my cat called?") reached a model that had never seen the answer.
 * Ask and Plan now continue the same saved thread and save it back, so the next message in any mode sees what was asked
 * and answered, in order. The thread is keyed by session and project, so another session never sees it.
 */
export interface SessionConversation {
  /** The saved thread this message continues, or null when there is none (or it was rewound and cleared). */
  prior: SessionThread | null;
  /** The message continues the session as a terminal or editor follow-up: no rewind is possible, the count goes up by one. */
  continues: boolean;
  /** User messages the page sent, as code mode counts them. */
  userMessageCount: number;
}

export async function loadSessionConversation(request: AgentRuntimeRequest, root: string): Promise<SessionConversation> {
  const userMessageCount = request.messages.filter((message) => message.role === 'user').length;
  // A wake sends the page's transcript with its wake note added, so it is never a rewind either (as in code mode).
  const continues = request.continuesSession === true && !request.wakes;
  const prior = request.sessionId
    ? await loadSessionThread(request.sessionId, root, continues ? undefined : userMessageCount).catch(() => null)
    : null;
  return { prior, continues, userMessageCount };
}

/**
 * Save the conversation after a run in Ask or Plan mode. Same fields as code mode's save, so the rewind and fork logic of
 * the session (turn marks, the user message count) keeps working across modes. A thread of fewer than two messages is not saved.
 */
export async function saveSessionConversation(
  request: AgentRuntimeRequest,
  root: string,
  conversation: SessionConversation,
  messages: ChatMessage[],
): Promise<void> {
  if (!request.sessionId || messages.length < 2) return;
  const previous = conversation.prior;
  await saveSessionThread({
    sessionId: request.sessionId,
    root,
    messages,
    savedAt: Date.now(),
    turns: (previous?.turns ?? 0) + 1,
    userMessageCount: conversation.continues ? (previous?.userMessageCount ?? 0) + 1 : conversation.userMessageCount,
    pendingChanges: previous?.pendingChanges,
    turnMarks: previous?.turnMarks,
    ...(previous?.worktreeId ? { worktreeId: previous.worktreeId } : {}),
    ...(previous?.extraDirs?.length ? { extraDirs: previous.extraDirs } : {}),
  });
}
