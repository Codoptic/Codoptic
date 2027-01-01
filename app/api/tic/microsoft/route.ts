/** Microsoft 365 is set up on the Mac only: the app id and the sign-in live in the macOS Keychain and never travel from the phone. */
import { z } from 'zod';
import { SecretKeychain } from '@/lib/code-space/runtime/mcp/keychain';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { disconnectMicrosoft, microsoftStatus, saveMicrosoftClient, startMicrosoftConnect } from '@/lib/microsoft/signIn';
import { MicrosoftError } from '@/lib/microsoft/client';
import { APPS, appsNeedingSignIn, appsOn } from '@/lib/microsoft/scopes';
import { readSettings, saveSettings } from '@/lib/tic/settings';
import { firstTic } from '@/lib/tic/store';
import { plainWords } from '@/lib/tic/plainWords';

/**
 * Changes only the part of the Microsoft settings that was asked for. Saving replaces the whole microsoft object, so every other part of
 * it is carried over: the per-app switches and Code's switch. The same shape and guards as Google's route (app/api/tic/google/route.ts).
 */
const change = async (part: { on?: boolean; code?: boolean; apps?: Partial<Record<(typeof APPS)[number], boolean>> }) => {
  const id = (await firstTic()).id;
  const current = await readSettings(id);
  return saveSettings(id, { microsoft: { ...current.microsoft, on: current.microsoft?.on === true, ...part } });
};

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const switches = z.object(Object.fromEntries(APPS.map((app) => [app, z.boolean()]))).strict();
const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('client'), clientId: z.string().trim().min(10).max(200), tenant: z.string().trim().max(200).optional() }).strict(),
  z.object({ do: z.literal('connect') }).strict(),
  z.object({ do: z.literal('apps'), apps: switches }).strict(),
  z.object({ do: z.literal('use'), tic: z.boolean().optional(), code: z.boolean().optional() }).strict(),
  z.object({ do: z.literal('disconnect') }).strict(),
]);

const macOnly = () => Response.json({ error: 'Microsoft 365 sign-in is set up on the Mac only.' }, { status: 409 });

function failed(error: unknown) {
  if (error instanceof MicrosoftError) return Response.json({ error: plainWords(error.message, 'Microsoft 365 could not be set up. Try again.') }, { status: 409 });
  return Response.json({ error: 'Microsoft 365 could not be set up.' }, { status: 409 });
}

export async function GET() {
  if (!SecretKeychain.available()) return macOnly();
  try {
    const settings = await readSettings((await firstTic()).id);
    const on = appsOn(settings.microsoft?.apps);
    const status = await microsoftStatus();
    return Response.json({
      ...status,
      apps: Object.fromEntries(APPS.map((app) => [app, on.includes(app)])),
      // Only the apps switched on whose permissions the sign-in does not have yet: each asks for a new sign-in, the others keep working.
      needsSignIn: appsNeedingSignIn(status.grantedScopes ?? [], on),
      use: { tic: settings.microsoft?.on === true, code: settings.microsoft?.code === true },
    });
  } catch (error) {
    return failed(error);
  }
}

export async function POST(req: Request) {
  if (!SecretKeychain.available()) return macOnly();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'That is not something Microsoft 365 setup does.' }, { status: 400 });
  try {
    if (parsed.data.do === 'client') {
      await saveMicrosoftClient({ clientId: parsed.data.clientId, tenant: parsed.data.tenant ?? '' });
      return Response.json({ ok: true });
    }
    if (parsed.data.do === 'connect') {
      // Asks Microsoft only for the apps that are switched on. The tools are offered from now on; until Microsoft says yes they answer that they are not connected.
      const current = await readSettings((await firstTic()).id);
      const { url } = await startMicrosoftConnect({}, appsOn(current.microsoft?.apps));
      await change({ on: true });
      return Response.json({ ok: true, url });
    }
    if (parsed.data.do === 'apps') {
      await change({ apps: parsed.data.apps });
      return Response.json({ ok: true });
    }
    if (parsed.data.do === 'use') {
      const part: { on?: boolean; code?: boolean } = {};
      if (parsed.data.tic !== undefined) part.on = parsed.data.tic;
      if (parsed.data.code !== undefined) part.code = parsed.data.code;
      await change(part);
      return Response.json({ ok: true });
    }
    // Disconnect forgets the sign-in here and turns Microsoft off for both Tic and Code; the app switches are kept.
    await disconnectMicrosoft();
    await change({ on: false, code: false });
    return Response.json({ ok: true });
  } catch (error) {
    return failed(error);
  }
}
