import { randomBytes } from 'node:crypto';

/**
 * One-time answers for the buttons on a notification. A token is tied to one approval and one choice, and is used once. It
 * lasts half a day, because people look at their phone later and the approval waits as long: an answered approval refuses it,
 * and the request still needs the phone's own sign-in. It lives only in this server's memory: a restart leaves the buttons to open the app instead.
 */

export const ANSWER_TOKEN_MS = 12 * 60 * 60_000;
const MAX_TOKENS = 200;

export type AnswerChoice = 'approve' | 'decline';
export interface AnswerGrant { toolCallId: string; runId: string; choice: AnswerChoice; expiresAt: number }

// On the global object, so a dev reload of this module keeps the tokens already sent.
const held: Map<string, AnswerGrant> = ((globalThis as { __codopticAnswerTokens?: Map<string, AnswerGrant> }).__codopticAnswerTokens ??= new Map());

function prune(now: number) {
  for (const [token, grant] of held) if (grant.expiresAt <= now) held.delete(token);
  // Oldest first when there are too many: a button that old is almost certainly stale.
  while (held.size >= MAX_TOKENS) held.delete(held.keys().next().value as string);
}

export function issueAnswerToken(grant: { toolCallId: string; runId: string; choice: AnswerChoice }, now = Date.now()): string {
  prune(now);
  const token = randomBytes(24).toString('base64url');
  held.set(token, { ...grant, expiresAt: now + ANSWER_TOKEN_MS });
  return token;
}

/** The grant behind a token, once. Null when the token is unknown, used, or past its time. */
export function redeemAnswerToken(token: string, now = Date.now()): AnswerGrant | null {
  if (!token) return null;
  const grant = held.get(token);
  held.delete(token);
  if (!grant || grant.expiresAt <= now) return null;
  return grant;
}
