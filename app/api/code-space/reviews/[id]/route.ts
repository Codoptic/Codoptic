import { FixAutonomySchema, loadReview, markReviewSeen, stopReview } from '@/lib/code-space/runtime/codeReview';
import { loadReviewView, setFindingTicked, startFix } from '@/lib/code-space/runtime/reviewFix';
import { deleteReview, dismissFinding, restoreFinding, resumeAudit } from '@/lib/code-space/runtime/securityAudit';
import { ModelTargetSchema, checkTargets, saidPlainly } from '@/lib/code-space/runtime/modelTarget';
import { resolveProviderCredentials } from '@/lib/code-space/runtime/run/shared';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { z } from 'zod';

export const runtime = 'nodejs';

const Action = z.union([
  z.object({ stop: z.literal(true) }),
  z.object({ fix: z.literal(true), autonomy: FixAutonomySchema.optional() }),
  z.object({ finding: z.number().int().nonnegative(), ticked: z.boolean() }),
  z.object({ resume: z.literal(true), model: ModelTargetSchema }),
  z.object({ dismiss: z.number().int().nonnegative(), reason: z.string().trim().min(1).max(500) }),
  z.object({ restore: z.number().int().nonnegative() }),
  z.object({ delete: z.literal(true) }),
]);

/** One review, with what its fixing run has said so far. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const review = await loadReviewView(id);
  if (!review) return Response.json({ error: 'There is no such review.' }, { status: 404 });
  // Opening a review is what the person does with it, so it stops waiting in Needs you.
  if (!review.seenAt) await markReviewSeen(id);
  return Response.json({ review });
}

/** Stops a review that is running. What it had found stays on its record. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await loadReviewView(id))) return Response.json({ error: 'There is no such review.' }, { status: 404 });
  return Response.json({ stopped: stopReview(id) });
}

/** Fixes the ticked findings, ticks one, carries a stopped audit on, or dismisses one of its findings. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const action = Action.safeParse(read.value);
  if (!action.success) return Response.json({ error: 'Say what to do with this review: stop it, fix it, or tick one finding.' }, { status: 400 });
  if ('finding' in action.data) {
    const set = await setFindingTicked(id, action.data.finding, action.data.ticked);
    return set.ok ? Response.json({ ok: true }) : Response.json({ error: set.error }, { status: 400 });
  }
  if ('fix' in action.data) {
    // The Mac says its own approval level; one that does not say is taken as suggest-only, the stricter reading.
    const started = await startFix(id, undefined, action.data.autonomy ?? 'suggest_only');
    return started.ok ? Response.json({ runId: started.runId }, { status: 202 }) : Response.json({ error: started.error }, { status: 400 });
  }
  if ('restore' in action.data) {
    const restored = await restoreFinding(id, action.data.restore);
    return restored.ok ? Response.json({ ok: true }) : Response.json({ error: restored.error }, { status: 400 });
  }
  if ('delete' in action.data) {
    const removed = await deleteReview(id);
    return removed.ok ? Response.json({ ok: true }) : Response.json({ error: removed.error }, { status: 400 });
  }
  if ('dismiss' in action.data) {
    const done = await dismissFinding(id, action.data.dismiss, action.data.reason);
    return done.ok ? Response.json({ ok: true }) : Response.json({ error: done.error }, { status: 400 });
  }
  if ('resume' in action.data) {
    const review = await loadReview(id);
    if (!review) return Response.json({ error: 'There is no such review.' }, { status: 404 });
    const checked = checkTargets(review.projectRoot, [action.data.model]);
    if (!checked.ok) return Response.json({ error: checked.error }, { status: 400 });
    try {
      const credentials = await resolveProviderCredentials(checked.root, { providerId: action.data.model.providerId, apiKey: action.data.model.apiKey ?? '', endpoint: action.data.model.endpoint });
      const carried = await resumeAudit(id, { session: { id: action.data.model.providerId, model: action.data.model.model, apiKey: credentials.apiKey || 'local', endpoint: credentials.endpoint } });
      return carried.ok ? Response.json({ id }, { status: 202 }) : Response.json({ error: carried.error }, { status: 400 });
    } catch (error) {
      return Response.json({ error: saidPlainly(error, 'The audit could not be carried on.') }, { status: 400 });
    }
  }
  if (!(await loadReviewView(id))) return Response.json({ error: 'There is no such review.' }, { status: 404 });
  return Response.json({ stopped: stopReview(id) });
}
