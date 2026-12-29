import { z } from 'zod';
import { startAudit } from '@/lib/code-space/runtime/securityAudit';
import { AuditFolderSchema } from '@/lib/code-space/runtime/auditFolders';
import { saidPlainly } from '@/lib/code-space/runtime/modelTarget';
import { resolveProviderCredentials } from '@/lib/code-space/runtime/run/shared';
import { FREE_ROUTER_MODELS } from '@/lib/agent/utils/provider-models';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { phoneProjects, projectOf } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({ projectId: z.string().min(1).max(64), scope: z.array(AuditFolderSchema).max(20).optional() });

/** Starts a security audit of a phone project, or of folders in it. The phone names the project, never a folder. */
export async function POST(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return Response.json({ error: 'Name the project, and any folders inside it.' }, { status: 400 });
  const project = await projectOf(body.data.projectId);
  if (!project || !(await phoneProjects({ copies: true })).some((item) => item.root === project.root)) return Response.json({ error: 'That project is no longer on this Mac.' }, { status: 404 });
  const chosen = FREE_ROUTER_MODELS[0]!;
  try {
    const credentials = await resolveProviderCredentials(project.root, { providerId: 'freerouter', apiKey: '', model: chosen });
    const { review } = await startAudit({
      projectRoot: project.root, projectName: project.name, scope: body.data.scope ?? [],
      session: { id: 'freerouter', model: chosen, apiKey: credentials.apiKey || 'local', endpoint: credentials.endpoint },
    });
    return Response.json({ id: review.id }, { status: 202 });
  } catch (error) {
    return Response.json({ error: saidPlainly(error, 'The audit could not be started.') }, { status: 400 });
  }
}
