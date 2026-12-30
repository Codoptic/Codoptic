import { redeemAnswerToken } from './answerTokens';

/** What the notification says after its button was used. Plain words, and a way on when it did not work. */
export interface NotificationAnswer { status: number; said: string }

/**
 * Applies the answer behind a notification button. The token decides the approval and the choice, never the request's
 * own words. `answer` is the runtime's own answer path, so the result is the same as an answer given in the app.
 */
export async function answerFromNotification(token: unknown, answer: (toolCallId: string, choice: 'approve' | 'decline') => Promise<{ status: number }>, now = Date.now()): Promise<NotificationAnswer> {
  const grant = redeemAnswerToken(typeof token === 'string' ? token : '', now);
  if (!grant) return { status: 410, said: 'This button has expired or was already used. Open Codoptic to answer.' };
  const result = await answer(grant.toolCallId, grant.choice);
  if (result.status === 409) return { status: 409, said: 'Already answered elsewhere, so nothing was changed.' };
  if (result.status !== 200) return { status: result.status, said: 'That did not work. Open Codoptic to answer.' };
  return { status: 200, said: grant.choice === 'approve' ? 'Approved on your Mac.' : 'Declined on your Mac.' };
}
