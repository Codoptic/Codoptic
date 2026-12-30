import { audioType, localSpeechMessage, MAX_AUDIO_BYTES, transcribe } from '@/lib/agent/freerouter/transcribe';
import { readBodyLimited } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/** A short recording from the message box, as text. The audio is passed on and not kept. */
export async function POST(req: Request): Promise<Response> {
  const mime = audioType(req.headers.get('content-type'));
  if (!mime) return Response.json({ error: 'Send a recording as webm, mp4, ogg, wav or mp3 audio.' }, { status: 415 });
  const read = await readBodyLimited(req, MAX_AUDIO_BYTES);
  if (!read.ok) return read.response;
  if (!read.bytes.length) return Response.json({ error: 'The recording is empty.' }, { status: 400 });
  try {
    const { text, model } = await transcribe({ bytes: read.bytes, mime }, { signal: req.signal, timeoutMs: 45_000 });
    return Response.json({ text: text.trim(), model });
  } catch (error) {
    const local = localSpeechMessage(error);
    if (local) return Response.json({ error: local }, { status: 503 });
    const status = (error as { status?: number }).status;
    console.error('[transcribe] failed', status ?? '', error instanceof Error ? error.name : '');
    return Response.json(
      { error: status === 401 ? 'No speech service accepted a key. Check the FreeRouter key in Settings, under Health.' : 'The speech service could not be reached. Your recording is kept, so you can try again.' },
      { status: 502 },
    );
  }
}
