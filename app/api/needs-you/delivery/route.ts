import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { settleDeliveryChoice } from '@/lib/needsYou/deliveryChoice';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/** The yes or fix given in Needs you. The same checks as the Issues tab: a pull request opens only from a ready run, a fix starts once. */
export async function POST(req: Request) {
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const body = (read.value ?? {}) as Record<string, unknown>;
  const result = await settleDeliveryChoice({ projectRoot: typeof body.projectRoot === 'string' ? body.projectRoot : '', key: typeof body.key === 'string' ? body.key : '', choice: body.choice });
  return Response.json(result.body, { status: result.status });
}
