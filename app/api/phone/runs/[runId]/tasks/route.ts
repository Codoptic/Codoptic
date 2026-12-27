import { listTasks } from '@/lib/code-space/runtime/taskBoard';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { isLive } from '@/lib/remote/inbox';
import { redactSecretText } from '@/lib/security/secrets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Helpers and commands the conversation has at work, and those that finished lately. Titles are redacted before they leave the Mac. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const runId = decodeURIComponent((await params).runId);
  const run = await readRunRecord(runId, isLive);
  if (!run) return Response.json({ error: { message: 'That run is no longer in the list.' } }, { status: 404 });
  const { running, finished } = await listTasks(run.sessionId, runId);
  const clean = (row: (typeof running)[number]) => ({ ...row, title: redactSecretText(row.title), ...(row.by ? { by: redactSecretText(row.by) } : {}), ...(row.note ? { note: redactSecretText(row.note) } : {}) });
  return Response.json({ running: running.map(clean), finished: finished.map(clean) });
}
