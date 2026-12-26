import { z } from 'zod';
import { changeAccess } from '@/lib/code-space/runtime/changeAccess';
import { accessState } from '@/lib/code-space/runtime/fullAccess';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ full: z.boolean() });

export async function GET() {
  return Response.json(accessState());
}

/** An approval decision like any other: proxy.ts asks for the approval nonce, which the agent's shell cannot read. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Say whether full access is on (full: true) or off.' }, { status: 400 });
  return Response.json(await changeAccess(parsed.data.full));
}
