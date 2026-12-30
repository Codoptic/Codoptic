import path from 'node:path';
import { allRunRecords, folderOfRun } from '../runIndex';
import { startDetachedRun, type DetachedStart } from '../detachedRun';
import { workflowRunsDir } from './workflowChat';
import { loadRun, RUN_ID } from './workflowStore';

/**
 * Carries on a workflow run that waits in Needs you, from its item's Approve or Resume button. The run is found by its id,
 * and the approved command is the key kept on its record, never a value the page sent. The agent then gets the same chat
 * message that `/name run=<id> approve=<step>` would be in the run's own conversation. A second press within a short
 * window is refused, so one press starts the run once.
 */

export type ResumeOutcome = { ok: true; runId: string } | { ok: false; status: 400 | 404 | 409 | 429 | 500; message: string };

/** Starts the agent run that carries the message, in the conversation the run started in. */
export type ResumeStart = (input: { projectRoot: string; sessionId: string; prompt: string }) => Promise<DetachedStart>;

export interface ResumeDeps {
  /** The project folder that holds the run, or null when no project on this Mac has it. */
  locate: (runId: string) => Promise<string | null>;
  start: ResumeStart;
}

/** A press this soon after a start is the same press again. The engine has saved its running state by then. */
const SAME_PRESS_MS = 30_000;
const recentStarts = new Map<string, number>();

const fail = (status: 400 | 404 | 409 | 429 | 500, message: string): ResumeOutcome => ({ ok: false, status, message });

/** Where a run's folder is, found among the projects that have a conversation with a run. */
export async function locateWorkflowRun(runId: string): Promise<string | null> {
  const roots = [...new Set((await allRunRecords()).map((record) => folderOfRun(record)))];
  return roots.find((root) => loadRun(workflowRunsDir(root), runId)) ?? null;
}

const defaultStart: ResumeStart = (input) =>
  startDetachedRun({ projectRoot: input.projectRoot, projectName: path.basename(input.projectRoot), prompt: input.prompt, mode: 'code', sessionId: input.sessionId });

export async function resumeWaitingRun(input: { runId: string; approve?: string }, deps: Partial<ResumeDeps> = {}): Promise<ResumeOutcome> {
  const { runId, approve } = input;
  if (!RUN_ID.test(runId)) return fail(400, 'That is not a workflow run id.');
  const root = await (deps.locate ?? locateWorkflowRun)(runId);
  if (!root) return fail(404, 'That workflow run is no longer on this Mac.');
  const loaded = loadRun(workflowRunsDir(root), runId);
  if (!loaded) return fail(404, 'That workflow run is no longer on this Mac.');
  const { run } = loaded;
  if (run.status !== 'paused_limit' && run.status !== 'stopped') return fail(409, 'This run is not waiting. It may already be going on.');
  if (!run.sessionId) return fail(409, 'The conversation this run started in is no longer on record.');
  const recent = recentStarts.get(runId);
  if (recent !== undefined && Date.now() - recent < SAME_PRESS_MS) return fail(409, 'This run is already being carried on.');

  const waiting = run.approvals ?? [];
  let prompt = `/${run.workflow} run=${runId}`;
  if (waiting.length) {
    if (!approve) return fail(400, waiting.length > 1 ? 'Several commands wait for your OK. Approve each one by its step.' : 'A command waits for your OK. Approve it by its step.');
    const chosen = waiting.find((item) => item.node === approve);
    if (!chosen) return fail(409, `There is no command waiting for your OK in this run for ${approve}.`);
    prompt += ` approve=${chosen.node}`;
  } else if (approve) {
    return fail(409, `There is no command waiting for your OK in this run for ${approve}.`);
  }

  recentStarts.set(runId, Date.now());
  const started = await (deps.start ?? defaultStart)({ projectRoot: root, sessionId: run.sessionId, prompt });
  if (!started.ok) {
    recentStarts.delete(runId);
    return fail(started.refusal === 'project_busy' ? 409 : started.refusal === 'run_limit' ? 429 : 500, started.error);
  }
  return { ok: true, runId: started.runId };
}
