import { NextResponse } from 'next/server';
import { z } from 'zod';
import { loadRules, parseRule, saveRules, type RuleSet } from '@/lib/code-space/runtime/permissionRules';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

/**
 * The permission rules of the project in a folder, for the settings panel. The workspace in the browser keeps its own
 * project ids and never registers a server project, so this names the folder (checked by the same path guard as every
 * other route) where /projects/[projectId]/permissions names a server record. Reading and changing rules needs the
 * approval secret (lib/security/approvalAuthority.ts), checked once in the proxy: a rule decides what runs without
 * asking, and the agent's own shell holds the API token but not that secret.
 */
const Effect = z.enum(['allow', 'ask', 'deny']);
const RuleBody = z.object({ rootPath: z.string().min(1), effect: Effect, rule: z.string().min(1).max(500) });

function rootFrom(value: string): { ok: true; root: string } | { ok: false; response: NextResponse } {
  const guarded = guardPath(value);
  return guarded.ok
    ? { ok: true, root: guarded.resolved }
    : { ok: false, response: NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 }) };
}

export async function GET(req: Request): Promise<Response> {
  const rootPath = new URL(req.url).searchParams.get('rootPath') ?? '';
  const target = rootFrom(rootPath);
  if (!target.ok) return target.response;
  try {
    return NextResponse.json({ rules: await loadRules(target.root) });
  } catch (error) {
    return publicErrorResponse(error);
  }
}

async function parseBody(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return { response: read.response } as const;
  const body = RuleBody.safeParse(read.value ?? {});
  if (!body.success) return { response: NextResponse.json({ error: 'Invalid request body' }, { status: 400 }) } as const;
  const target = rootFrom(body.data.rootPath);
  if (!target.ok) return { response: target.response } as const;
  return { body: body.data, root: target.root } as const;
}

/** Add one rule. A rule that is already there is not repeated, and an unreadable rule is refused. */
export async function POST(req: Request): Promise<Response> {
  const parsed = await parseBody(req);
  if ('response' in parsed) return parsed.response ?? NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  if (!parseRule(parsed.body.rule)) return NextResponse.json({ error: 'That is not a valid permission rule. Use Tool or Tool(specifier).' }, { status: 400 });
  try {
    const current = await loadRules(parsed.root);
    const rule = parsed.body.rule.trim();
    const list = current[parsed.body.effect];
    const next: RuleSet = { ...current, [parsed.body.effect]: list.includes(rule) ? list : [...list, rule] };
    return NextResponse.json({ rules: await saveRules(parsed.root, next) });
  } catch (error) {
    return error instanceof Error && /too many/i.test(error.message)
      ? NextResponse.json({ error: error.message }, { status: 400 })
      : publicErrorResponse(error);
  }
}

/** Remove one rule from one list. */
export async function DELETE(req: Request): Promise<Response> {
  const parsed = await parseBody(req);
  if ('response' in parsed) return parsed.response ?? NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  try {
    const current = await loadRules(parsed.root);
    const rule = parsed.body.rule.trim();
    const next: RuleSet = { ...current, [parsed.body.effect]: current[parsed.body.effect].filter((item) => item !== rule) };
    return NextResponse.json({ rules: await saveRules(parsed.root, next) });
  } catch (error) {
    return publicErrorResponse(error);
  }
}
