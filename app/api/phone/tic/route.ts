import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { redactSecretsDeep } from '@/lib/security/secrets';
import { performTicAction, TicActionSchema, ticConversation, ticExportResponse, ticView } from '@/lib/tic/api';
import { confirmId } from '@/lib/tic/confirmId';
import { needsPasskey } from '@/lib/tic/phoneConfirm';
import { ticStreamResponse } from '@/lib/tic/stream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const params = new URL(req.url).searchParams;
  const tic = params.get('tic') ?? undefined;
  if (params.get('export') === '1') return ticExportResponse(tic);
  if (params.get('stream') === '1') return ticStreamResponse(tic, req.signal, { redact: redactSecretsDeep });
  const conversation = params.get('conversation');
  if (conversation) {
    const found = await ticConversation(tic, conversation);
    if ('gone' in found) return Response.json({ error: 'That conversation is no longer here.', gone: true }, { status: 404 });
    return Response.json(redactSecretsDeep(found));
  }
  return Response.json(redactSecretsDeep(await ticView(tic)));
}

export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const { toolCallId, ...body } = (read.value && typeof read.value === 'object' ? read.value : {}) as { toolCallId?: unknown } & Record<string, unknown>;
  const parsed = TicActionSchema.safeParse(body);
  if (!parsed.success) return Response.json({ ok: false, error: 'That is not something Tic can do.' }, { status: 400 });
  if (await needsPasskey(parsed.data)) {
    const confirmed = caller.confirmed ? decodeURIComponent(caller.confirmed) : null;
    // The confirmation was made for this exact action, so it cannot be spent on a different one.
    if (!confirmed || typeof toolCallId !== 'string' || toolCallId !== confirmed || toolCallId !== (await confirmId(body))) {
      return Response.json({ ok: false, error: 'Confirm this with your passkey.', code: 'confirm' }, { status: 403 });
    }
  }
  const reply = await performTicAction(parsed.data, 'phone');
  return Response.json(reply, { status: reply.ok ? 200 : 409 });
}
