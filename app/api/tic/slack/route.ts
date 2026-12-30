/** Slack is set up on the Mac only: the bot and app tokens never travel from the phone. */
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { removeSlack, saveSlackTokens, slackStatus, startSlack, startSlackPairing, testSlack } from '@/lib/tic/channels/slack';
import { saveSettings } from '@/lib/tic/settings';
import { firstTic } from '@/lib/tic/store';
import { plainWords } from '@/lib/tic/plainWords';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('tokens'), bot: z.string().trim().min(10).max(300), app: z.string().trim().min(10).max(300) }).strict(),
  z.object({ do: z.literal('test') }).strict(),
  z.object({ do: z.literal('pair') }).strict(),
  z.object({ do: z.literal('remove') }).strict(),
]);

export async function GET() {
  return Response.json(await slackStatus((await firstTic()).id));
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'That is not something Slack setup does.' }, { status: 400 });
  const ticId = (await firstTic()).id;
  try {
    const action = parsed.data;
    if (action.do === 'tokens') {
      const bot = await saveSlackTokens({ bot: action.bot, app: action.app });
      await saveSettings(ticId, { slack: { on: true } });
      startSlack(ticId);
      return Response.json({ ok: true, ...bot });
    }
    if (action.do === 'test') return Response.json({ ok: true, ...(await testSlack(ticId)) });
    if (action.do === 'pair') {
      const pairing = await startSlackPairing(ticId);
      startSlack(ticId);
      return Response.json({ ok: true, ...pairing });
    }
    await removeSlack(ticId);
    return Response.json({ ok: true });
  } catch (error) {
    // Slack's and the checks' own words are written for the person and never carry a token.
    return Response.json({ error: plainWords(error instanceof Error ? error.message : undefined, 'Slack could not be set up. Try again.') }, { status: 409 });
  }
}
