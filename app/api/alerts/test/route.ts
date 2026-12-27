import { z } from 'zod';
import { sendTestAlert } from '@/lib/alerts/service';
import { testFailure } from '@/lib/alerts/saveChoices';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({ channel: z.enum(['mac', 'email', 'ntfy']) }).strict();

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Choose mac, email or ntfy.' }, { status: 400 });
  try {
    return Response.json({ message: await sendTestAlert(parsed.data.channel) });
  } catch (error) {
    return Response.json({ error: testFailure(error) }, { status: 502 });
  }
}
