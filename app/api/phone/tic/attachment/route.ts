import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { resolveTicId, stageUpload } from '@/lib/tic/attachments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * One file from the phone, kept in the Tic's own folder until the message that names it is sent. The existing phone
 * attachment route only serves files in the shared store, so it cannot take an upload; this one can.
 */
export async function POST(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.phoneMedia);
  if (!read.ok) return read.response;
  const body = (read.value && typeof read.value === 'object' ? read.value : {}) as { name?: unknown; data?: unknown };
  try {
    const tic = await resolveTicId(new URL(req.url).searchParams.get('tic') ?? undefined);
    const staged = await stageUpload(tic, typeof body.name === 'string' ? body.name : '', typeof body.data === 'string' ? body.data : '');
    return Response.json({ ok: true, ...staged });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : 'The file could not be attached.' }, { status: 400 });
  }
}
