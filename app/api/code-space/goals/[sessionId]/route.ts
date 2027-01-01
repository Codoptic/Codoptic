import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { z } from 'zod';
import { runtimeTry } from '@/lib/code-space/runtime/improveRun';
import { improveId, markImproveStopped, stopImprove, superviseImprove } from '@/lib/code-space/runtime/run/improveDriver';
import { createImproveGoal, goalView, ImproveSettingsSchema, loadGoal, updateGoal } from '@/lib/code-space/runtime/goalStore';
import { loadState } from '@/lib/improve/state';
import { improveViewOf } from '@/lib/improve/view';
import { roundAskingFor } from '@/lib/improve/asking';
import { allRunRecords } from '@/lib/code-space/runtime/runIndex';
import { listParkedToolCalls } from '@/lib/code-space/runtime/pendingToolApproval';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';
import type { ProviderId } from '@/lib/agent/providers';

export const runtime = 'nodejs';

/**
 * The session's goal, with the run working on it now: after a server restart that is a run the page did not start. An improve-by-number
 * goal also carries its loop's view (`improve`): the numbers, the rounds and the kept changes, in words the page can show.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const goal = await loadGoal((await params).sessionId);
  if (!goal) return Response.json({ goal: null });
  if (goal.goalKind !== 'improve') return Response.json({ goal: goalView(goal) });
  const state = await loadState(improveId(goal)).catch(() => null);
  const asking = roundAskingFor(goal.sessionId, await allRunRecords(), (runId) => listParkedToolCalls(runId));
  return Response.json({ goal: goalView(goal), improve: improveViewOf(state, { ...goal, usedMs: goalView(goal).usedMs, limitSet: goal.improve?.maxHours !== undefined }, asking) });
}

const StartBody = z.object({
  projectRoot: z.string().min(1).max(1_000),
  projectName: z.string().min(1).max(200),
  improve: ImproveSettingsSchema,
  model: z.string().max(200).default(''),
  providerId: ProviderIdSchema.default('freerouter'),
  apiKey: z.string().max(500).default(''),
});
const NoteBody = z.object({ note: z.string().trim().min(1).max(2_000) });

/**
 * Starts an improve-by-number goal for this session, with its measure in the body. The loop runs in the background and the response
 * is the goal as it stands at the start. A body with only `note` adds a note for the agent's next round instead.
 */
export async function POST(req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const raw: unknown = read.value;
  const note = NoteBody.safeParse(raw);
  if (note.success) {
    // Only a live improve goal takes a note: a note to another goal, or to one that has ended, would never be read.
    const current = await loadGoal(sessionId);
    if (!current || current.goalKind !== 'improve' || !['active', 'waiting', 'asleep'].includes(current.status)) {
      return Response.json({ error: 'There is no improve-by-number goal running in this chat to take a note.' }, { status: 404 });
    }
    const saved = await updateGoal(sessionId, (goal) => {
      goal.improveNotes = [...(goal.improveNotes ?? []), note.data.note].slice(-50);
    });
    return saved ? Response.json({ goal: goalView(saved) }) : Response.json({ error: 'There is no improve-by-number goal running in this chat to take a note.' }, { status: 404 });
  }
  const parsed = StartBody.safeParse(raw);
  if (!parsed.success) return Response.json({ error: 'The measure is not complete: check the command, the number rule and the direction.' }, { status: 400 });
  const body = parsed.data;
  // A goal that is still running, waiting or asleep is not replaced: the person stops it first. An ended one is replaced.
  const existing = await loadGoal(sessionId);
  if (existing && ['active', 'waiting', 'asleep'].includes(existing.status)) {
    const what = existing.goalKind === 'improve' ? 'An improve-by-number goal' : `The goal "${existing.condition.slice(0, 120)}"`;
    const state = existing.status === 'waiting' ? 'is waiting to go on' : existing.status === 'asleep' ? 'is asleep' : 'is still running';
    return Response.json({ error: `${what} ${state} in this chat. Stop it before you start another.` }, { status: 409 });
  }

  const providerId = body.providerId as ProviderId;
  const request = {
    sessionId, projectRoot: body.projectRoot, projectName: body.projectName, messages: [{ role: 'user' as const, content: `Improve by number: ${body.improve.command}` }],
    model: body.model, providerId, apiKey: body.apiKey, mode: 'code' as const, openTabs: [], attachments: [], autonomy: 'auto_safe_tools' as const,
  };
  const goal = await createImproveGoal({
    settings: body.improve, root: body.projectRoot, sessionId, request: request as never, maxMs: Math.round((body.improve.maxHours ?? 90 * 24) * 60 * 60_000),
  });
  void superviseImprove({
    goal,
    runTry: runtimeTry({ projectName: body.projectName, model: body.model, providerId, apiKey: body.apiKey }),
    session: { id: providerId, model: body.model, apiKey: body.apiKey },
  }).catch(() => undefined);
  return Response.json({ goal: goalView(goal), loop: improveId(goal) }, { status: 202 });
}

/** Stops the improve loop of this session. The best version is kept; an unfinished try is cleaned up on the next start. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  if (stopImprove(sessionId)) return Response.json({ stopped: true });
  // No loop runs in this process (a restart): the goal is marked stopped, so it does not start again.
  const goal = await loadGoal(sessionId);
  if (goal?.goalKind === 'improve' && (await markImproveStopped(goal))) return Response.json({ stopped: true });
  return Response.json({ stopped: false });
}
