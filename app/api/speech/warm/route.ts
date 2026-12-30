import { warmLocalSpeech } from '@/lib/speech/local';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Asked when talk mode opens. Answers at once; the model loads behind it. */
export async function POST() {
  void warmLocalSpeech();
  return Response.json({ ok: true }, { status: 202 });
}
