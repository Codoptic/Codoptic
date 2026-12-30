import { issueAnswerToken, type AnswerChoice } from './answerTokens';

export interface NotificationAction { action: AnswerChoice; title: string; token: string }

/**
 * The buttons for one approval: Approve and Decline, each with its own token. None when the approval must be answered in
 * the app, so a risky approval still opens the app.
 */
export function answerActions(need: { toolCallId: string; runId: string }, answerable: boolean, now = Date.now()): NotificationAction[] {
  if (!answerable) return [];
  return [
    { action: 'approve', title: 'Approve', token: issueAnswerToken({ toolCallId: need.toolCallId, runId: need.runId, choice: 'approve' }, now) },
    { action: 'decline', title: 'Decline', token: issueAnswerToken({ toolCallId: need.toolCallId, runId: need.runId, choice: 'decline' }, now) },
  ];
}
