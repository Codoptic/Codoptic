import { z } from 'zod';
import { ReviewSourceSchema, startReview } from '@/lib/code-space/runtime/codeReview';
import { autoFixAfterReview, listReviewViews } from '@/lib/code-space/runtime/reviewFix';
import { phoneAutonomy } from '@/lib/remote/phonePolicy';
import { saidPlainly } from '@/lib/code-space/runtime/modelTarget';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { resolveProviderCredentials } from '@/lib/code-space/runtime/run/shared';
import { FREE_ROUTER_MODELS } from '@/lib/agent/utils/provider-models';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { phoneProjects, projectOf } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { isLive } from '@/lib/remote/inbox';
import { phoneReview } from '@/lib/remote/phoneReview';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({
  projectId: z.string().min(1).max(64).optional(),
  runId: z.string().min(1).max(200).optional(),
  source: ReviewSourceSchema.optional(),
  model: z.string().max(300).optional(),
  focus: z.literal('security').optional(),
  fix: z.literal(true).optional(),
}).refine((value) => Boolean(value.projectId || value.runId));

async function phoneRoots(): Promise<Set<string>> {
  return new Set((await phoneProjects({ copies: true })).map((item) => item.root));
}

/** Reviews of this Mac's phone projects. The phone never sees a folder path. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const projectId = new URL(req.url).searchParams.get('projectId');
  const roots = await phoneRoots();
  const project = projectId ? await projectOf(projectId) : null;
  if (projectId && !project) return Response.json({ error: 'That project is no longer on this Mac.' }, { status: 404 });
  const reviews = (await listReviewViews()).filter((item) => roots.has(item.projectRoot) && (!project || item.projectRoot === project.root));
  return Response.json({ reviews: reviews.map(phoneReview) });
}

/** Starts a review from the phone. The phone names the project or the run, never a folder. */
export async function POST(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Say what to review: uncommitted changes, a branch, or a pull request number.' }, { status: 400 });
  let projectRoot: string;
  let projectName: string;
  let model = parsed.data.model?.trim();
  let sessionId: string | undefined;
  if (parsed.data.runId) {
    const run = await readRunRecord(parsed.data.runId, isLive);
    if (!run) return Response.json({ error: 'That session is no longer in the list.' }, { status: 404 });
    const roots = await phoneRoots();
    if (!roots.has(run.projectRoot)) return Response.json({ error: 'That project is no longer on this Mac.' }, { status: 404 });
    projectRoot = run.projectRoot;
    projectName = run.projectName;
    sessionId = run.sessionId;
    model = model || run.model;
  } else {
    const project = await projectOf(parsed.data.projectId!);
    if (!project) return Response.json({ error: 'That project is no longer on this Mac.' }, { status: 404 });
    projectRoot = project.root;
    projectName = project.name;
  }
  const source = parsed.data.source ?? { kind: 'uncommitted' as const };
  const chosen = model || FREE_ROUTER_MODELS[0]!;
  try {
    const credentials = await resolveProviderCredentials(projectRoot, { providerId: 'freerouter', apiKey: '', model: chosen });
    const { review } = await startReview({
      projectRoot,
      projectName,
      source,
      ...(parsed.data.focus ? { focus: parsed.data.focus } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(parsed.data.fix ? { fixOnFinish: true } : {}),
      autonomy: phoneAutonomy(), afterDone: autoFixAfterReview,
      session: { id: 'freerouter', model: chosen, apiKey: credentials.apiKey || 'local', endpoint: credentials.endpoint },
    });
    return Response.json({ id: review.id }, { status: 202 });
  } catch (error) {
    return Response.json({ error: saidPlainly(error, 'The review could not be started.') }, { status: 400 });
  }
}
