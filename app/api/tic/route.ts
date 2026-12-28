import { performTicAction, TicActionSchema, ticConversation, ticExportResponse, ticView } from '@/lib/tic/api';
import { ticStreamResponse } from '@/lib/tic/stream';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const tic = params.get('tic') ?? undefined;
  if (params.get('export') === '1') return ticExportResponse(tic);
  if (params.get('stream') === '1') return ticStreamResponse(tic, req.signal);
  const conversation = params.get('conversation');
  if (conversation) return Response.json(await ticConversation(tic, conversation));
  return Response.json(await ticView(tic));
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const parsed = TicActionSchema.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'That is not something Tic can do.' }, { status: 400 });
  const reply = await performTicAction(parsed.data, 'mac');
  return Response.json(reply, { status: reply.ok ? 200 : 409 });
}
