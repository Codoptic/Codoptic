import type { CodeSpaceAgentSession, CodeSpaceMessage } from '@/lib/code-space/core';

/** Statuses in which a run is still writing to the conversation. */
const ACTIVE_STATUSES: ReadonlyArray<CodeSpaceAgentSession['status']> = ['running', 'planning', 'applying', 'reviewing', 'checking'];

export type BranchPlan =
  | {
      ok: true;
      /** Index in `messages` of the last message the branch keeps. */
      cutIndex: number;
      /** Which user message the cut belongs to, counted as the run request counts them (1-based). */
      ordinal: number;
      /** True when the branch starts from an assistant reply, so the turn's answer is kept too. */
      includeReply: boolean;
    }
  | { ok: false; reason: string };

/**
 * Decide whether "Branch from here" is possible on a message, and where the cut falls.
 * A user message keeps itself and what came before. An assistant reply keeps its whole turn, so it is
 * only offered for the last reply of a turn: the agent's memory cannot be cut in the middle of a turn.
 */
export function planBranch(session: CodeSpaceAgentSession, messageId: string): BranchPlan {
  const { messages } = session;
  const index = messages.findIndex((message) => message.id === messageId);
  if (index < 0) return { ok: false, reason: 'That message is no longer in this conversation.' };
  const message = messages[index]!;
  if (message.role === 'user') {
    return { ok: true, cutIndex: index, ordinal: userCountThrough(messages, index), includeReply: false };
  }
  if (message.role !== 'assistant') return { ok: false, reason: 'Only prompts and replies can start a branch.' };

  let turnStart = -1;
  for (let i = index - 1; i >= 0 && turnStart < 0; i -= 1) if (messages[i]!.role === 'user') turnStart = i;
  if (turnStart < 0) return { ok: false, reason: 'This reply has no prompt before it, so it cannot start a branch.' };

  // The reply's turn runs until the next prompt. Another reply inside that span means this one was not the last.
  // Scanned in place: this runs for every reply on each render while a run streams.
  let nextPrompt = -1;
  for (let i = index + 1; i < messages.length; i += 1) {
    if (messages[i]!.role === 'user') {
      nextPrompt = i;
      break;
    }
    if (messages[i]!.role === 'assistant') {
      return { ok: false, reason: 'Branch from the last reply of a turn. Earlier replies in it are followed by more work.' };
    }
  }

  const turnClosed = nextPrompt >= 0;
  if (!turnClosed && ACTIVE_STATUSES.includes(session.status)) {
    return { ok: false, reason: 'Wait for this reply to finish, then branch from it.' };
  }
  return { ok: true, cutIndex: index, ordinal: userCountThrough(messages, turnStart), includeReply: true };
}

function userCountThrough(messages: CodeSpaceMessage[], index: number): number {
  let count = 0;
  for (let i = 0; i <= index; i += 1) if (messages[i]!.role === 'user') count += 1;
  return count;
}

/**
 * The new conversation: the messages up to the cut, with the run state of the original left behind.
 * The original session is not modified. Tool calls are kept only when they finished before the cut.
 */
export function buildBranchSession(args: {
  original: CodeSpaceAgentSession;
  cutIndex: number;
  id: string;
  now: number;
  carriedMemory: boolean;
}): CodeSpaceAgentSession {
  const { original } = args;
  const messages = original.messages.slice(0, args.cutIndex + 1);
  const cutAt = messages[messages.length - 1]?.createdAt ?? 0;
  const toolCalls = original.toolCalls.filter((call) => call.createdAt <= cutAt);
  return {
    ...original,
    id: args.id,
    title: `${original.title} (branch)`,
    status: 'idle',
    messages,
    toolCalls,
    toolCallCount: toolCalls.length,
    plan: [],
    clarifyingQuestions: [],
    clarifyingQuestionAnswers: {},
    pendingPanelDiffs: [],
    diffConfirmation: undefined,
    todos: [],
    changesets: [],
    verificationResults: [],
    filesChanged: [],
    runFeed: [],
    patchHistory: [],
    coverageLedger: undefined,
    agentChangesets: [],
    planMarkdown: undefined,
    runtimePhase: undefined,
    runtimeStatus: undefined,
    runInfo: undefined,
    runCursor: undefined,
    followRunId: undefined,
    connectionLost: false,
    waitingForSlot: false,
    queuedMessages: [],
    knowledgeGraph: undefined,
    archived: false,
    createdAt: args.now,
    updatedAt: args.now,
    forkedFrom: { sessionId: original.id, title: original.title, carriedMemory: args.carriedMemory },
  };
}
