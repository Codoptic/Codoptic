import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { z } from 'zod';
import { startAudit } from '@/lib/code-space/runtime/securityAudit';
import { ModelTargetSchema, checkTargets, saidPlainly } from '@/lib/code-space/runtime/modelTarget';
import { resolveProviderCredentials } from '@/lib/code-space/runtime/run/shared';
import { AuditFolderSchema } from '@/lib/code-space/runtime/auditFolders';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({ projectRoot: z.string().min(1).max(4_096), projectName: z.string().min(1).max(200), scope: z.array(AuditFolderSchema).max(20).optional(), model: ModelTargetSchema });

/** Starts a security audit of a project, or of the folders chosen in it. Answers as soon as it is started. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return Response.json({ error: 'Name the project, and any folders as paths inside it.' }, { status: 400 });
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const { projectRoot, projectName, scope = [], model } = body.data;
  const checked = checkTargets(projectRoot, [model]);
  if (!checked.ok) return Response.json({ error: checked.error }, { status: 400 });
  try {
    const credentials = await resolveProviderCredentials(checked.root, { providerId: model.providerId, apiKey: model.apiKey ?? '', endpoint: model.endpoint });
    const { review } = await startAudit({
      projectRoot: checked.root, projectName, scope, session: { id: model.providerId, model: model.model, apiKey: credentials.apiKey || 'local', endpoint: credentials.endpoint },
    });
    return Response.json({ id: review.id }, { status: 202 });
  } catch (error) {
    return Response.json({ error: saidPlainly(error, 'The audit could not be started.') }, { status: 400 });
  }
}
