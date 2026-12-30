import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { z } from 'zod';
import { AutonomyLevelSchema } from '@/lib/code-space/domain';
import { clampAutonomy } from '@/lib/code-space/runtime/autonomyCeiling';
import { MAX_TRIES, MIN_TRIES, startComparison } from '@/lib/code-space/runtime/compareRuns';
import { ModelTargetSchema, checkTargets, saidPlainly } from '@/lib/code-space/runtime/modelTarget';
import { AgentRuntimeRequestSchema } from '@/lib/code-space/runtime/run/schemas';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({
  projectRoot: z.string().min(1).max(4_096),
  projectName: z.string().min(1).max(200),
  task: z.string().trim().min(1).max(100_000),
  models: z.array(ModelTargetSchema).min(MIN_TRIES).max(MAX_TRIES),
  maxHours: z.number().min(0.05).max(12).default(2),
  /** The person's own setting. Commands it does not cover wait for an approval, which the run board shows. */
  autonomy: AutonomyLevelSchema.default('auto_safe_tools'),
  /** 'manual': the person keeps one result. 'auto': the evidence chooses, and keeps the winner when one passes. */
  choose: z.enum(['manual', 'auto']).default('manual'),
});

/** Gives one task to several models, each in its own copy of the last commit. Answers as soon as they are started. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return Response.json({ error: `Send a task and ${MIN_TRIES} to ${MAX_TRIES} models.` }, { status: 400 });
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const { projectRoot, projectName, task, models, maxHours } = body.data;
  const checked = checkTargets(projectRoot, models);
  if (!checked.ok) return Response.json({ error: checked.error }, { status: 400 });
  const autonomy = clampAutonomy(body.data.autonomy).value;
  if (autonomy === 'suggest_only') return Response.json({ error: 'Comparing models needs Auto: in Confirm no edit is made until you accept it, so there would be no result to compare. Your files are not touched until you keep one.' }, { status: 400 });
  const request = AgentRuntimeRequestSchema.parse({
    sessionId: 'comparison', projectRoot: checked.root, projectName, messages: [{ role: 'user', content: task }], autonomy,
  });
  try {
    const { comparison } = await startComparison(request, models, maxHours * 60 * 60_000, undefined, { choose: body.data.choose });
    return Response.json({ id: comparison.id }, { status: 202 });
  } catch (error) {
    return Response.json({ error: saidPlainly(error, 'The comparison could not be started.') }, { status: 400 });
  }
}
