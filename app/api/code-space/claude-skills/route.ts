import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { addClaudeSkill, listClaudeSkills, removeClaudeSkill } from '@/lib/code-space/runtime/claudeSkills';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The skills Claude has on this computer, and whether Codoptic has each one. Names and descriptions only. */
export async function GET(): Promise<Response> {
  try {
    return Response.json({ offers: await listClaudeSkills() });
  } catch (error) {
    return Response.json({ error: toPublicError(error, 'Claude\'s skills could not be read.').message }, { status: 500 });
  }
}

const Body = z.object({ action: z.enum(['add', 'remove']), id: z.string().regex(/^(?:pack|skill):[a-z][a-z0-9-]{0,63}$/) });

/** Adds, updates or removes one, named by its id from the list. A path is never taken from the page. */
export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return Response.json({ error: 'Invalid request body' }, { status: 400 });
  const result = await (body.data.action === 'add' ? addClaudeSkill : removeClaudeSkill)(body.data.id);
  return result.ok ? Response.json({ ok: true, ...('note' in result ? { note: result.note } : {}) }) : Response.json({ error: result.reason }, { status: 409 });
}
