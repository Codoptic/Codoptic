import { z } from 'zod';
import { markReviewSeen, stopReview, type CodeReview } from '@/lib/code-space/runtime/codeReview';
import { loadReviewView, setFindingTicked, startFix } from '@/lib/code-space/runtime/reviewFix';
import { phoneAutonomy } from '@/lib/remote/phonePolicy';
import { deleteReview, dismissFinding, restoreFinding, resumeAudit } from '@/lib/code-space/runtime/securityAudit';
import { resolveProviderCredentials } from '@/lib/code-space/runtime/run/shared';
import { FREE_ROUTER_MODELS } from '@/lib/agent/utils/provider-models';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { phoneProjects } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { phoneReview } from '@/lib/remote/phoneReview';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.union([
  z.object({ stop: z.literal(true) }),
  z.object({ fix: z.literal(true) }),
  z.object({ finding: z.number().int().nonnegative(), ticked: z.boolean() }),
  z.object({ resume: z.literal(true) }),
  z.object({ dismiss: z.number().int().nonnegative(), reason: z.string().trim().min(1).max(500) }),
  z.object({ restore: z.number().int().nonnegative() }),
  z.object({ delete: z.literal(true) }),
]);

async function owned(id: string): Promise<CodeReview | null> {
  const review = await loadReviewView(id);
  if (!review) return null;
  const roots = new Set((await phoneProjects({ copies: true })).map((item) => item.root));
  return roots.has(review.projectRoot) ? review : null;
}

/** One review, without the folder it ran in. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const review = await owned(decodeURIComponent((await params).id));
  if (!review) return Response.json({ error: 'There is no such review.' }, { status: 404 });
  if (!review.seenAt) await markReviewSeen(review.id);
  return Response.json({ review: phoneReview(review) });
}

/** Stops a review that is running, fixes its ticked findings, or ticks one. What it had found stays on its record. The gateway only lets POST through. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const action = Body.safeParse(read.value);
  if (!action.success) return Response.json({ error: 'Say stop, fix, or which finding to tick.' }, { status: 400 });
  const review = await owned(decodeURIComponent((await params).id));
  if (!review) return Response.json({ error: 'There is no such review.' }, { status: 404 });
  if ('finding' in action.data) {
    const set = await setFindingTicked(review.id, action.data.finding, action.data.ticked);
    return set.ok ? Response.json({ ok: true }) : Response.json({ error: set.error }, { status: 400 });
  }
  if ('fix' in action.data) {
    // The phone's own approval setting, read now and kept on the fix (a later look does not change it).
    const started = await startFix(review.id, undefined, phoneAutonomy());
    return started.ok ? Response.json({ runId: started.runId }, { status: 202 }) : Response.json({ error: started.error }, { status: 400 });
  }
  if ('restore' in action.data) {
    const restored = await restoreFinding(review.id, action.data.restore);
    return restored.ok ? Response.json({ ok: true }) : Response.json({ error: restored.error }, { status: 400 });
  }
  if ('delete' in action.data) {
    const removed = await deleteReview(review.id);
    return removed.ok ? Response.json({ ok: true }) : Response.json({ error: removed.error }, { status: 400 });
  }
  if ('dismiss' in action.data) {
    const done = await dismissFinding(review.id, action.data.dismiss, action.data.reason);
    return done.ok ? Response.json({ ok: true }) : Response.json({ error: done.error }, { status: 400 });
  }
  if ('resume' in action.data) {
    const chosen = FREE_ROUTER_MODELS[0]!;
    const credentials = await resolveProviderCredentials(review.projectRoot, { providerId: 'freerouter', apiKey: '', model: chosen }).catch(() => null);
    if (!credentials) return Response.json({ error: 'The audit could not be carried on: the model is not set up on this Mac.' }, { status: 400 });
    const carried = await resumeAudit(review.id, { session: { id: 'freerouter', model: chosen, apiKey: credentials.apiKey || 'local', endpoint: credentials.endpoint } });
    return carried.ok ? Response.json({ id: review.id }, { status: 202 }) : Response.json({ error: carried.error }, { status: 400 });
  }
  return Response.json({ stopped: stopReview(review.id) });
}
