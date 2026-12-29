import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { z } from 'zod';
import { FixAutonomySchema, ReviewSourceSchema, startReview } from '@/lib/code-space/runtime/codeReview';
import { autoFixAfterReview } from '@/lib/code-space/runtime/reviewFix';
import { ModelTargetSchema, checkTargets, saidPlainly } from '@/lib/code-space/runtime/modelTarget';
import { resolveProviderCredentials } from '@/lib/code-space/runtime/run/shared';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({ projectRoot: z.string().min(1).max(4_096), projectName: z.string().min(1).max(200), source: ReviewSourceSchema, model: ModelTargetSchema, focus: z.literal('security').optional(), fix: z.literal(true).optional(), sessionId: z.string().min(1).max(200).optional(), autonomy: FixAutonomySchema.optional() });

/** Starts a review of a pull request, a branch or the uncommitted changes. Answers as soon as it is started. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return Response.json({ error: 'Say what to review: uncommitted changes, a branch, or a pull request number.' }, { status: 400 });
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const { projectRoot, projectName, source, model, focus, fix, sessionId, autonomy } = body.data;
  const checked = checkTargets(projectRoot, [model]);
  if (!checked.ok) return Response.json({ error: checked.error }, { status: 400 });
  try {
    // Refuses to send a key kept on the server to an address the page chose.
    const credentials = await resolveProviderCredentials(checked.root, { providerId: model.providerId, apiKey: model.apiKey ?? '', endpoint: model.endpoint });
    // The approval setting of a later fix comes from the conversation that asked (sent by the page), and is never full access.
    const { review } = await startReview({
      projectRoot: checked.root, projectName, source, ...(focus ? { focus } : {}), ...(sessionId ? { sessionId } : {}), ...(fix ? { fixOnFinish: true } : {}),
      autonomy: autonomy ?? 'suggest_only', afterDone: autoFixAfterReview,
      session: { id: model.providerId, model: model.model, apiKey: credentials.apiKey || 'local', endpoint: credentials.endpoint },
    });
    return Response.json({ id: review.id }, { status: 202 });
  } catch (error) {
    return Response.json({ error: saidPlainly(error, 'The review could not be started.') }, { status: 400 });
  }
}
