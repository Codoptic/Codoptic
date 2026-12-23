import { loadReview, stopReview } from '@/lib/code-space/runtime/codeReview';

export const runtime = 'nodejs';

/** Stops a review that is running. What it had found stays on its record. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await loadReview(id))) return Response.json({ error: 'There is no such review.' }, { status: 404 });
  return Response.json({ stopped: stopReview(id) });
}
