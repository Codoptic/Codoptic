import { z } from 'zod';
import { audioType, localSpeechMessage, MAX_AUDIO_BYTES, transcribe } from '@/lib/agent/freerouter/transcribe';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.strictObject({ type: z.string().max(100), data: z.base64().min(1).max(Math.ceil(MAX_AUDIO_BYTES / 3) * 4) });

/** A short recording from the phone's message box, as text. It comes as JSON, the only kind of body the gateway takes, and is not kept. */
export async function POST(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.phoneMedia);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  const mime = parsed.success ? audioType(parsed.data.type) : null;
  if (!parsed.success || !mime) return Response.json({ error: 'That recording could not be read. Try again.' }, { status: 400 });
  try {
    const { text } = await transcribe({ bytes: Buffer.from(parsed.data.data, 'base64'), mime }, { signal: req.signal, timeoutMs: 45_000 });
    return Response.json({ text: text.trim() });
  } catch (error) {
    const local = localSpeechMessage(error);
    if (local) return Response.json({ error: local }, { status: 503 });
    console.error('[phone transcribe] failed', (error as { status?: number }).status ?? '', error instanceof Error ? error.name : '');
    return Response.json({ error: 'The speech service could not be reached. Your recording is kept, so you can try again.' }, { status: 502 });
  }
}
