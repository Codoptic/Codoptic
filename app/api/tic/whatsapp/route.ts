/** WhatsApp is linked on the Mac only: the linked device's credentials never travel to the phone. */
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { linkWhatsApp, unlinkWhatsApp, whatsappStatus } from '@/lib/tic/channels/whatsapp';
import { firstTic } from '@/lib/tic/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.discriminatedUnion('do', [
  // The person has read the warning about WhatsApp restricting or banning an unofficial client. Refused without it.
  z.object({ do: z.literal('link'), accepted: z.literal(true) }).strict(),
  z.object({ do: z.literal('unlink') }).strict(),
]);

export async function GET() {
  return Response.json(await whatsappStatus((await firstTic()).id));
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Read the WhatsApp warning, then link again.' }, { status: 400 });
  const ticId = (await firstTic()).id;
  try {
    if (parsed.data.do === 'link') return Response.json({ ok: true, ...(await linkWhatsApp(ticId)) });
    await unlinkWhatsApp(ticId);
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'WhatsApp could not be set up.' }, { status: 409 });
  }
}
