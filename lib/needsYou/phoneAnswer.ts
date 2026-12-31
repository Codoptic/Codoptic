import { ALREADY_ON_MAC, CHANGED, COULD_NOT_SEND, RISKY, GONE } from './format';
import { approvalAnswerable } from './answerable';
import { argumentsFingerprint } from './fingerprint';
import type { NeedView } from '@/lib/remote/types';

/**
 * Answers one waiting approval from the phone's list. The same yes or no the Mac gives (one settle, once), and only when
 * the request is the one the person was shown: same id, same arguments, still plain. Nothing here can grant anything for
 * later: an approval is always for this one step.
 */
export interface ApprovalAnswer { toolCallId: string; decision: 'approve' | 'decline'; fingerprint: string }
export interface ApprovalDeps {
  /** The live approval for this tool call, or null once it is answered or gone. */
  parked: (toolCallId: string) => { name: string; input: unknown } | null;
  /** What the phone's list shows now. */
  needs: () => Promise<NeedView[]>;
  /** The Mac's own settle for one tool call: the same one the page and the notification buttons use. */
  settle: (toolCallId: string, answer: { decision: 'approved'; scope: 'once' } | { decision: 'rejected' }) => Promise<{ status: number; body: Record<string, unknown> }>;
}
export type PhoneAnswerCode = 'ok' | 'risky' | 'changed' | 'answered' | 'gone' | 'failed';
export interface PhoneAnswerResult { ok: boolean; code: PhoneAnswerCode; status: number; said: string }

const reply = (code: PhoneAnswerCode, status: number, said: string, ok = false): PhoneAnswerResult => ({ ok, code, status, said });

export async function answerApprovalFromPhone(input: ApprovalAnswer, deps: ApprovalDeps): Promise<PhoneAnswerResult> {
  const call = deps.parked(input.toolCallId);
  if (!call) return reply('answered', 409, ALREADY_ON_MAC);
  const need = (await deps.needs()).find((candidate) => candidate.kind === 'approval' && candidate.toolCallId === input.toolCallId);
  if (!need) return reply('gone', 409, GONE);
  // Decline is always one tap. Approve is only for a plain request: a risky one opens in full first.
  if (input.decision === 'approve' && !approvalAnswerable(need)) return reply('risky', 403, RISKY);
  if (argumentsFingerprint(call) !== input.fingerprint) return reply('changed', 409, CHANGED);
  const approve = input.decision === 'approve';
  const answer = await deps.settle(input.toolCallId, approve ? { decision: 'approved', scope: 'once' } : { decision: 'rejected' });
  if (answer.status === 409) return reply('answered', 409, ALREADY_ON_MAC);
  if (answer.status === 404) return reply('gone', 409, GONE);
  if (answer.status !== 200 || (approve && answer.body.approved === false)) return reply('failed', 502, COULD_NOT_SEND);
  return reply('ok', 200, approve ? 'Approved' : 'Declined', true);
}
