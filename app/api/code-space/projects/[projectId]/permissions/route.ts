import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ProjectManager } from '@/lib/code-space/runtime';
import { PublicError, publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { loadRules, parseRule, saveRules, type RuleSet } from '@/lib/code-space/runtime/permissionRules';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/**
 * The project's permission rules (parity audit). Reading and changing them needs the approval nonce
 * (lib/security/approvalAuthority.ts), because a rule decides what runs without asking: the agent's own shell
 * holds the API token but not that secret, so it cannot grant itself a rule.
 */
const Effect = z.enum(['allow', 'ask', 'deny']);
const RuleBody = z.object({ effect: Effect, rule: z.string().min(1).max(500) });

async function rootFor(projectId: string): Promise<string> {
  const project = await new ProjectManager().getProject(projectId);
  if (!project) throw new PublicError('Project not found', 404);
  return project.rootPath;
}

export async function GET(_req: Request, { params: paramsPromise }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await paramsPromise;
    return NextResponse.json({ rules: await loadRules(await rootFor(projectId)) });
  } catch (error) {
    return publicErrorResponse(error);
  }
}

/** Add one rule. A rule that is already there is not repeated, and an unreadable rule is refused. */
export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ projectId: string }> }) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = RuleBody.safeParse(read.value ?? {});
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  if (!parseRule(body.data.rule)) return NextResponse.json({ error: 'That is not a valid permission rule. Use Tool or Tool(specifier).' }, { status: 400 });
  try {
    const { projectId } = await paramsPromise;
    const root = await rootFor(projectId);
    const current = await loadRules(root);
    const next: RuleSet = { ...current, [body.data.effect]: [...current[body.data.effect], body.data.rule.trim()] };
    return NextResponse.json({ rules: await saveRules(root, next) });
  } catch (error) {
    return error instanceof Error && /too many/i.test(error.message)
      ? NextResponse.json({ error: error.message }, { status: 400 })
      : publicErrorResponse(error);
  }
}

/** Remove one rule from one list. */
export async function DELETE(req: Request, { params: paramsPromise }: { params: Promise<{ projectId: string }> }) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = RuleBody.safeParse(read.value ?? {});
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  try {
    const { projectId } = await paramsPromise;
    const root = await rootFor(projectId);
    const current = await loadRules(root);
    const next: RuleSet = { ...current, [body.data.effect]: current[body.data.effect].filter((item) => item !== body.data.rule.trim()) };
    return NextResponse.json({ rules: await saveRules(root, next) });
  } catch (error) {
    return publicErrorResponse(error);
  }
}
