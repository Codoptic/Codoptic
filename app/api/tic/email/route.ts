/** Tic's own mailbox is set up on the Mac only: the mailbox password is stored in the Mac's Keychain and never leaves it. */
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { SecretKeychain } from '@/lib/code-space/runtime/mcp/keychain';
import { EmailSetupSchema, emailStatus, OwnersSchema, removeEmail, saveEmail, saveOwners, startEmail } from '@/lib/tic/channels/email';
import { firstTic } from '@/lib/tic/store';
import { plainWords } from '@/lib/tic/plainWords';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.discriminatedUnion('do', [
  EmailSetupSchema.extend({ do: z.literal('setup') }).strict(),
  OwnersSchema.extend({ do: z.literal('owners') }).strict(),
  z.object({ do: z.literal('remove') }).strict(),
]);

const macOnly = () => Response.json({ error: 'Tic’s mailbox is set up on the Mac only.' }, { status: 409 });

export async function GET() {
  if (!SecretKeychain.available()) return macOnly();
  return Response.json(await emailStatus((await firstTic()).id));
}

export async function POST(req: Request) {
  if (!SecretKeychain.available()) return macOnly();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'That is not something mailbox set-up does.' }, { status: 400 });
  const ticId = (await firstTic()).id;
  try {
    if (parsed.data.do === 'setup') {
      const { do: _do, ...input } = parsed.data;
      await saveEmail(ticId, input);
      startEmail(ticId);
      return Response.json({ ok: true, status: await emailStatus(ticId) });
    }
    if (parsed.data.do === 'owners') return Response.json({ ok: true, status: await saveOwners(ticId, { ownerAddresses: parsed.data.ownerAddresses }) });
    await removeEmail(ticId);
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: plainWords(error instanceof Error ? error.message : undefined, 'Tic’s mailbox could not be set up. Try again.') }, { status: 409 });
  }
}
