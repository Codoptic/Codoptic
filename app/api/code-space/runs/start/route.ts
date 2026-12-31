import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { startDetachedRun } from '@/lib/code-space/runtime/detachedRun';
import { followSession } from '@/lib/code-space/runtime/followSession';
import { RunAgentSchema } from '@/lib/code-space/runtime/run/schemas';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

/**
 * Starts a run that keeps going after the caller leaves: the MCP server and other agents use it. Autonomy is deliberately
 * not an input. The server's default applies, and the operator's ceiling still clamps it. Unknown fields are refused, so a
 * caller that sends `autonomy` gets an error rather than a silent downgrade.
 */
const StartBody = z
  .object({
    // Absolute on purpose: a relative path would be read against the Codoptic server's folder, not the caller's.
    projectRoot: z.string().min(1).max(4_096).refine((value) => path.isAbsolute(value), { message: 'The project path must be absolute.' }),
    prompt: z.string().trim().min(1).max(8_000),
    mode: z.enum(['ask', 'plan', 'code']),
    goal: z
      .object({
        condition: z.string().trim().min(1).max(40_000),
        maxHours: z.number().min(0.05).max(2160).optional(),
      })
      .strict()
      .optional(),
    /** Work in the run's own copy of the project, on its own branch. */
    ownCopy: z.boolean().optional(),
    /** The branch the own copy starts from (stacked on it). */
    copyFrom: z.string().trim().min(1).max(200).optional(),
    /** Another coding agent on this Mac that does the work. */
    agent: RunAgentSchema.optional(),
    /** The conversation to write into. One that has had a run is carried on, with all that was said; otherwise it starts. */
    sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/, { message: 'The conversation id is not valid.' }).optional(),
  })
  .strict()
  .refine((value) => !value.agent || value.mode === 'code', { message: 'Another agent works in mode code.', path: ['agent'] })
  .refine((value) => !value.goal || value.mode === 'code', { message: 'A goal needs mode code.', path: ['goal'] });

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = StartBody.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: requestProblem(parsed.error) }, { status: 400 });

  const guarded = guardPath(parsed.data.projectRoot);
  const isFolder = guarded.ok && (await fs.stat(guarded.resolved).then((info) => info.isDirectory(), () => false));
  if (!guarded.ok || !isFolder) {
    return Response.json({ error: guarded.ok ? 'That project folder does not exist on this Mac.' : (guarded.reason ?? 'That project folder is not allowed.') }, { status: 400 });
  }

  const followed = parsed.data.sessionId ? await followSession(parsed.data.sessionId, parsed.data.prompt) : null;
  if (followed) return followed.ok ? Response.json({ runId: followed.runId }, { status: 201 }) : Response.json({ error: followed.message }, { status: 409 });

  const started = await startDetachedRun({
    projectRoot: guarded.resolved,
    projectName: path.basename(guarded.resolved),
    prompt: parsed.data.prompt,
    mode: parsed.data.mode,
    goal: parsed.data.goal,
    ownCopy: parsed.data.ownCopy,
    copyFrom: parsed.data.copyFrom,
    agent: parsed.data.agent,
    sessionId: parsed.data.sessionId,
  });
  // Busy is not a fault: a caller can wait and try again, which a 500 does not tell it. A busy git project can also start
  // its own copy, which the caller is told it may do.
  if (!started.ok) return Response.json({ error: started.error, ...(started.offerOwnCopy ? { offerOwnCopy: true } : {}) }, { status: started.refusal === 'project_busy' ? 409 : started.refusal === 'run_limit' ? 429 : 500 });
  return Response.json({ runId: started.runId }, { status: 201 });
}
