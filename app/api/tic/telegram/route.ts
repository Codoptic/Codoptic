/** Telegram is set up on the Mac only: the bot's token never travels from the phone. */
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { removeTelegram, saveTelegramToken, startPairing, startTelegram, telegramStatus } from '@/lib/tic/channels/telegram';
import { saveSettings } from '@/lib/tic/settings';
import { firstTic } from '@/lib/tic/store';
import { plainWords } from '@/lib/tic/plainWords';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('token'), token: z.string().trim().min(10).max(200) }).strict(),
  z.object({ do: z.literal('pair') }).strict(),
  z.object({ do: z.literal('remove') }).strict(),
]);

export async function GET() {
  return Response.json(await telegramStatus((await firstTic()).id));
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'That is not something Telegram setup does.' }, { status: 400 });
  const ticId = (await firstTic()).id;
  try {
    if (parsed.data.do === 'token') {
      const bot = await saveTelegramToken(parsed.data.token);
      await saveSettings(ticId, { telegram: { on: true } });
      startTelegram(ticId);
      return Response.json({ ok: true, username: bot.username });
    }
    if (parsed.data.do === 'pair') {
      const pairing = await startPairing(ticId);
      startTelegram(ticId);
      return Response.json({ ok: true, ...pairing });
    }
    await removeTelegram(ticId);
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: plainWords(error instanceof Error ? error.message : undefined, 'Telegram could not be set up. Try again.') }, { status: 409 });
  }
}
