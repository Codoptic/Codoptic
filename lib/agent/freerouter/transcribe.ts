import { getKeyPool, withKeyRotation } from '@/lib/agent/providers/keyPool';
import { makeRetryError } from '@/lib/agent/providers/retry';
import { freeRouterConfigured, transcribeWithGateway, type FreeRouterCallOptions } from './client';
import { recordServiceUse } from '@/lib/analytics/record';
import { readSpeechSettings } from '@/lib/speech/settings';
import { transcribeOnMac } from '@/lib/speech/local';
import { LocalSpeechError } from '@/lib/speech/worker';

/** FreeRouter takes 4 MiB a request, form fields included. */
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024 - 64 * 1024;

export interface Recording {
  bytes: Uint8Array;
  mime: string;
}

const EXTENSION: Record<string, string> = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/mpeg': 'mp3' };
/** What a recording may be, from its declared type. Null when it is no audio a browser records. */
export function audioType(header: string | null): string | null {
  const type = header?.split(';')[0]?.trim().toLowerCase() ?? '';
  return type in EXTENSION ? type : null;
}
export const audioFile = ({ bytes, mime }: Recording): [Blob, string] => [new Blob([bytes as BlobPart], { type: mime }), `speech.${EXTENSION[mime] ?? 'webm'}`];

/** Speech to text: both of FreeRouter's transcription models, then Fish Audio with this machine's own keys. */
export async function transcribe(recording: Recording, opts: FreeRouterCallOptions = {}): Promise<{ text: string; model: string }> {
  // "On this Mac" never falls back to a cloud service: a failure is reported, and the person can switch in Settings.
  if (readSpeechSettings().engine === 'mac') {
    return { text: await transcribeOnMac(recording, { signal: opts.signal }), model: 'on-this-mac' };
  }
  let last: unknown = null;
  if (freeRouterConfigured()) {
    for (const model of ['fish/transcribe-2-pro', 'elevenlabs/scribe_v2'] as const) {
      try {
        return { text: await transcribeWithGateway(model, ...audioFile(recording), opts), model };
      } catch (error) {
        if (opts.signal?.aborted) throw error;
        last = error;
      }
    }
  }
  const pool = getKeyPool('fish');
  if (!pool.size) throw last ?? Object.assign(new Error('No speech service is set up. Add a FreeRouter or Fish Audio key.'), { status: 401 });
  const text = await withKeyRotation(
    pool,
    async (key) => {
      const form = new FormData();
      form.append('audio', ...audioFile(recording));
      const timeout = AbortSignal.timeout(opts.timeoutMs ?? 60_000);
      const res = await fetch('https://api.fish.audio/v1/asr', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, model: 'transcribe-2-pro' },
        body: form,
        signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      });
      if (!res.ok) throw await makeRetryError(res);
      return ((await res.json()) as { text?: string }).text ?? '';
    },
    { signal: opts.signal },
  );
  // The Fish route is counted here; the gateway route is counted by its own call.
  recordServiceUse({ kind: 'voice', provider: 'fish', model: 'transcribe-2-pro' });
  return { text, model: 'fish-audio:transcribe-2-pro' };
}

/** The message to show for a failed transcription on this Mac, or null for any other failure. */
export function localSpeechMessage(error: unknown): string | null {
  return error instanceof LocalSpeechError ? error.message : null;
}
