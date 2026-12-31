import { argumentsFingerprint } from './fingerprint';
import type { NeedView } from '@/lib/remote/types';
import type { NeedItem } from './types';

/**
 * The phone's answer fields for one approval. A request that is set up at the Mac, is yours, or is a tool server's form
 * gets none: it opens in full. A risky one gets Decline and See details, never a one-tap Approve.
 */
export function approvalFields(need: NeedView, call: { name: string; input: unknown } | null): Pick<NeedItem, 'decide' | 'risky'> {
  if (!need.toolCallId || !call || need.atMac || need.yours || need.form) return {};
  return { decide: { toolCallId: need.toolCallId, fingerprint: argumentsFingerprint(call) }, risky: need.critical === true };
}

/** One question with its options, for a typed or picked answer in the list. Several questions open in full. */
export function questionAsk(need: NeedView): NeedItem['ask'] {
  const questions = need.questions ?? [];
  if (questions.length !== 1) return undefined;
  const [question] = questions as [NonNullable<NeedView['questions']>[number]];
  return { runId: need.runId, questionId: question.id, question: question.question, several: question.several, options: question.options.map((option) => option.label) };
}
