/** Google is set up on the Mac only: the client secret and the sign-in live in the macOS Keychain and never travel from the phone. */
import { z } from 'zod';
import { SecretKeychain } from '@/lib/code-space/runtime/mcp/keychain';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { disconnectGoogle, googleStatus, GoogleError, saveGoogleClient, startGoogleConnect } from '@/lib/tic/connectors/google';
import { saveSettings } from '@/lib/tic/settings';
import { firstTic } from '@/lib/tic/store';
import { plainWords } from '@/lib/tic/plainWords';

const turn = async (on: boolean) => saveSettings((await firstTic()).id, { google: { on } });

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('client'), clientId: z.string().trim().min(10).max(200), clientSecret: z.string().trim().min(10).max(200) }).strict(),
  z.object({ do: z.literal('connect') }).strict(),
  z.object({ do: z.literal('disconnect') }).strict(),
]);

const macOnly = () => Response.json({ error: 'Google sign-in is set up on the Mac only.' }, { status: 409 });

function failed(error: unknown) {
  if (error instanceof GoogleError) return Response.json({ error: plainWords(error.message, 'Google could not be set up. Try again.') }, { status: 409 });
  return Response.json({ error: 'Google could not be set up.' }, { status: 409 });
}

export async function GET() {
  if (!SecretKeychain.available()) return macOnly();
  try {
    return Response.json(await googleStatus());
  } catch (error) {
    return failed(error);
  }
}

export async function POST(req: Request) {
  if (!SecretKeychain.available()) return macOnly();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'That is not something Google setup does.' }, { status: 400 });
  try {
    if (parsed.data.do === 'client') {
      await saveGoogleClient({ clientId: parsed.data.clientId, clientSecret: parsed.data.clientSecret });
      return Response.json({ ok: true });
    }
    if (parsed.data.do === 'connect') {
      const { url } = await startGoogleConnect();
      // The tools are offered from now on; until Google says yes they answer that they are not connected.
      await turn(true);
      return Response.json({ ok: true, url });
    }
    const { revoked } = await disconnectGoogle();
    await turn(false);
    return Response.json({ ok: true, revoked });
  } catch (error) {
    return failed(error);
  }
}
