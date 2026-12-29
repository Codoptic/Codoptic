import { z } from 'zod';
import { stopReview, type CodeReview } from '@/lib/code-space/runtime/codeReview';
import { loadReviewView, setFindingTicked, startFix } from '@/lib/code-space/runtime/reviewFix';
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
    const started = await startFix(review.id);
    return started.ok ? Response.json({ runId: started.runId }, { status: 202 }) : Response.json({ error: started.error }, { status: 400 });
  }
  return Response.json({ stopped: stopReview(review.id) });
}
