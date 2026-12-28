import { listTasks, readTask } from '@/lib/code-space/runtime/taskBoard';
import { onHelperWorkChange } from '@/lib/code-space/runtime/helperWork';
import { streamTaskDetail, wantsTaskStream } from '@/lib/code-space/runtime/taskStream';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { isLive } from '@/lib/remote/inbox';
import { redactSecretText } from '@/lib/security/secrets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Helpers and commands the conversation has at work, and those that finished lately. Titles are redacted before they leave the Mac. With `task`, what that one has said and done. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const runId = decodeURIComponent((await params).runId);
  const run = await readRunRecord(runId, isLive);
  if (!run) return Response.json({ error: { message: 'That run is no longer in the list.' } }, { status: 404 });
  const task = new URL(req.url).searchParams.get('task');
  if (task) {
    const clean = async () => {
      const detail = await readTask(run.sessionId, runId, task);
      if (!detail) return null;
      return {
        ...detail,
        text: detail.text ? redactSecretText(detail.text) : detail.text,
        report: detail.report ? redactSecretText(detail.report) : detail.report,
        steps: detail.steps?.map((step) => ({ ...step, text: redactSecretText(step.text), ...(step.detail ? { detail: redactSecretText(step.detail) } : {}) })),
      };
    };
    if (wantsTaskStream(req)) {
      const helper = task.startsWith('helper:') ? task.slice(task.lastIndexOf('/') + 1) : '';
      const helperRun = task.startsWith('helper:') ? task.slice('helper:'.length, task.lastIndexOf('/')) : '';
      return streamTaskDetail(req, clean, helper ? (tick) => onHelperWorkChange((changedRun, id) => {
        if (changedRun === helperRun && id === helper) tick();
      }) : undefined);
    }
    const detail = await clean();
    if (!detail) return Response.json({ error: { message: 'That task is no longer kept.' } }, { status: 404 });
    return Response.json(detail);
  }
  const { running, finished } = await listTasks(run.sessionId, runId);
  const clean = (row: (typeof running)[number]) => ({ ...row, title: redactSecretText(row.title), ...(row.by ? { by: redactSecretText(row.by) } : {}), ...(row.note ? { note: redactSecretText(row.note) } : {}) });
  return Response.json({ running: running.map(clean), finished: finished.map(clean) });
}
