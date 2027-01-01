/** Try it and Compare on a Tic agent: read the last run, and save one of its rows as an example. Nothing here sends or runs a model. */
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { readLastTry } from '@/lib/tic/agents/lastTry';
import { saveLastTryExample } from '@/lib/tic/agents/saveExample';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TicId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const Body = z.object({ do: z.literal('saveExample'), tic: TicId, index: z.number().int().min(0).max(50) }).strict();

export async function GET(req: Request) {
  const tic = TicId.safeParse(new URL(req.url).searchParams.get('tic'));
  if (!tic.success) return Response.json({ error: 'Say which Tic.' }, { status: 400 });
  return Response.json({ lastTry: await readLastTry(tic.data) });
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'That is not something examples can do.' }, { status: 400 });
  const saved = await saveLastTryExample(parsed.data.tic, parsed.data.index);
  return saved.ok ? Response.json({ text: saved.text }) : Response.json({ error: saved.reason }, { status: 409 });
}
