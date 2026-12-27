import { endPhoneTerminals } from '@/lib/remote/terminal';
import { z } from 'zod';
import { toString as qrCode } from 'qrcode';
import { endSessionsOf, removePhone } from '@/lib/remote/access';
import { pairingLink, remoteStatus, setRemote } from '@/lib/remote/service';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.discriminatedUnion('do', [
  z.strictObject({ do: z.enum(['on', 'off', 'pair', 'lock']) }),
  z.strictObject({ do: z.literal('remove'), id: z.string().min(1).max(100) }),
]);

/** Phone access, set at the Mac only: the gateway has no way to this address. */
export async function GET() {
  return Response.json(await remoteStatus());
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'That is not something phone access can do.' }, { status: 400 });
  const { data } = parsed;
  if (data.do === 'on' || data.do === 'off') await setRemote(data.do === 'on');
  if (data.do === 'lock') endSessionsOf();
  if (data.do === 'remove') {
    await removePhone(data.id);
    endPhoneTerminals(data.id);
  }
  if (data.do === 'pair') {
    const made = pairingLink();
    if (!made) return Response.json({ error: 'Turn phone access on first.' }, { status: 409 });
    return Response.json({ ...(await remoteStatus()), ...made, qr: await qrCode(made.link, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) });
  }
  return Response.json(await remoteStatus());
}
