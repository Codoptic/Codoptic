/** Google is set up on the Mac only: the client secret and the sign-in live in the macOS Keychain and never travel from the phone. */
import { z } from 'zod';
import { SecretKeychain } from '@/lib/code-space/runtime/mcp/keychain';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { checkGoogle, disconnectGoogle, googleStatus, GoogleError, saveGoogleClient, startGoogleConnect } from '@/lib/tic/connectors/google';
import { readSettings, saveSettings } from '@/lib/tic/settings';
import { APPS, appsNeedingSignIn, appsOn } from '@/lib/google/scopes';
import { firstTic } from '@/lib/tic/store';
import { plainWords } from '@/lib/tic/plainWords';

/**
 * Changes only the part of the Google settings that was asked for. Saving replaces the whole google object, so every other part of it
 * is carried over: the per-app switches and Code's switch (A9).
 */
const change = async (part: { on?: boolean; code?: boolean; apps?: Partial<Record<(typeof APPS)[number], boolean>> }) => {
  const id = (await firstTic()).id;
  const current = await readSettings(id);
  return saveSettings(id, { google: { ...current.google, on: current.google?.on === true, ...part } });
};

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('client'), clientId: z.string().trim().min(10).max(200), clientSecret: z.string().trim().min(10).max(200) }).strict(),
  z.object({ do: z.literal('connect') }).strict(),
  z.object({ do: z.literal('apps'), apps: z.object(Object.fromEntries(APPS.map((app) => [app, z.boolean()]))).strict() }).strict(),
  z.object({ do: z.literal('use'), tic: z.boolean().optional(), code: z.boolean().optional() }).strict(),
  z.object({ do: z.literal('check') }).strict(),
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
    const settings = await readSettings((await firstTic()).id);
    const on = appsOn(settings.google?.apps);
    const status = await googleStatus();
    return Response.json({
      ...status,
      apps: Object.fromEntries(APPS.map((app) => [app, on.includes(app)])),
      // Only the apps switched on whose scopes Google has not granted: each asks for a new sign-in, and the others keep working.
      needsSignIn: appsNeedingSignIn(status.grantedScopes ?? [], on),
      use: { tic: settings.google?.on === true, code: settings.google?.code === true },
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
  if (!parsed.success) return Response.json({ error: 'That is not something Google setup does.' }, { status: 400 });
  try {
    if (parsed.data.do === 'client') {
      await saveGoogleClient({ clientId: parsed.data.clientId, clientSecret: parsed.data.clientSecret });
      return Response.json({ ok: true });
    }
    if (parsed.data.do === 'connect') {
      // Asks Google only for the apps that are switched on; Google may show only the ones it does not have yet.
      const current = await readSettings((await firstTic()).id);
      const { url } = await startGoogleConnect({}, appsOn(current.google?.apps));
      // The tools are offered from now on; until Google says yes they answer that they are not connected.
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
    if (parsed.data.do === 'check') {
      return Response.json({ ok: true, ...(await checkGoogle()) });
    }
    // Disconnect ends the sign-in at Google too, and turns Google off for both Tic and Code.
    const { revoked } = await disconnectGoogle();
    await change({ on: false, code: false });
    return Response.json({ ok: true, revoked });
  } catch (error) {
    return failed(error);
  }
}
