import { allRunRecords, folderOfRun } from '../code-space/runtime/runIndex';
import { workflowRunsDir } from '../code-space/runtime/workflows/workflowChat';
import { listRuns, loadRun } from '../code-space/runtime/workflows/workflowStore';
import type { NeedItem } from './types';

/**
 * Saved-workflow runs that wait for the person: a command that needs an OK, a pause for a model limit, and a run the person
 * stopped. Read from the run records, so they are still listed after a restart. Each item opens the conversation the run was
 * started in, where its card holds Approve or Resume.
 */

const conversationHref = (sessionId?: string) => (sessionId ? `/code?session=${encodeURIComponent(sessionId)}` : '/runs');

/** The waiting items of one project's workflow runs. */
export function workflowNeedsFor(root: string): NeedItem[] {
  const out: NeedItem[] = [];
  const runs = workflowRunsDir(root);
  for (const listing of listRuns(runs)) {
    if (listing.status !== 'paused_limit' && listing.status !== 'stopped') continue;
    const loaded = loadRun(runs, listing.runId);
    if (!loaded) continue;
    const { run } = loaded;
    const base = { group: 'waiting' as const, who: `Workflow /${run.workflow}`, since: run.updatedAt, at: run.updatedAt, href: conversationHref(run.sessionId), runId: run.runId, ...(run.sessionId ? { sessionId: run.sessionId } : {}), dismissable: false };
    const approvals = run.approvals ?? [];
    if (approvals.length) {
      for (const approval of approvals) out.push({ ...base, id: `workflow-approval:${run.runId}:${approval.node}`, kind: 'workflow_approval', what: `Waiting for your OK to run ${approval.command}.`, resume: { approve: approval.node } });
    } else if (listing.status === 'paused_limit') {
      out.push({ ...base, id: `workflow-limit:${run.runId}`, kind: 'workflow_limit', what: 'Paused by a model limit. Resume to carry on from the first step not finished.', resume: {} });
    } else {
      out.push({ ...base, id: `workflow-stopped:${run.runId}`, kind: 'workflow_stopped', what: 'Stopped. Resume to carry on from the first step not finished.', resume: {} });
    }
  }
  return out;
}

/** Every project folder that has a conversation with a run, read for its workflow runs. */
export async function workflowNeeds(): Promise<NeedItem[]> {
  const roots = new Set((await allRunRecords()).map((record) => folderOfRun(record)));
  return [...roots].flatMap((root) => workflowNeedsFor(root));
}
