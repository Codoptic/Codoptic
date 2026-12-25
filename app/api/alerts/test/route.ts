import { z } from 'zod';
import { sendTestAlert } from '@/lib/alerts/service';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({ channel: z.enum(['mac', 'email', 'ntfy']) }).strict();

/** What went wrong, in words a person can act on. The mail server's own text can hold the account, so it is not passed on. */
function reason(error: unknown): string {
  const code = (error as { code?: string }).code;
  if (code === 'EAUTH') return 'The mail server refused the sign-in. Check the user name and password.';
  if (code) return 'The server could not be reached. Check its address and port.';
  return error instanceof Error && error.name === 'Error' ? error.message : 'The server could not be reached. Check its address.';
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Choose mac, email or ntfy.' }, { status: 400 });
  try {
    return Response.json({ message: await sendTestAlert(parsed.data.channel) });
  } catch (error) {
    return Response.json({ error: reason(error) }, { status: 502 });
  }
}
