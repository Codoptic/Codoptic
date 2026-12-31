import path from 'node:path';
import { approveOpen, startFixForBreak } from '@/lib/code-space/runtime/delivery/actions';

/**
 * The yes or fix given in Needs you, on the Mac or the phone. The same checks as the Issues tab: a pull request opens only
 * from a ready run, and a fix starts once.
 */
export async function settleDeliveryChoice(input: { projectRoot: string; key: string; choice: unknown }): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!path.isAbsolute(input.projectRoot) || !input.key) return { status: 400, body: { error: 'That item is not known.' } };
  const outcome =
    input.choice === 'review' || input.choice === 'draft'
      ? await approveOpen(input.projectRoot, input.key, input.choice)
      : input.choice === 'fix'
        ? await startFixForBreak(input.projectRoot, input.key)
        : null;
  if (!outcome) return { status: 400, body: { error: 'Choose what to do.' } };
  if (!outcome.ok) return { status: outcome.status, body: { error: outcome.error } };
  return { status: 200, body: { ok: true } };
}
