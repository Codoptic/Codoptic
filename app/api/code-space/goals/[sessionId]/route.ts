import { goalView, loadGoal } from '@/lib/code-space/runtime/goalStore';

export const runtime = 'nodejs';

/** The session's goal, with the run working on it now: after a server restart that is a run the page did not start. */
export async function GET(_req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const goal = await loadGoal((await params).sessionId);
  return Response.json({ goal: goal ? goalView(goal) : null });
}
