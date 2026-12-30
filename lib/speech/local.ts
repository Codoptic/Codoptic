import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { processShared } from '@/lib/processShared';
import { findModels } from './discover';
import { backendForThisMac, findFfmpeg, SMALL_MODEL, venvPython, whisperDir, workerScript, type Backend } from './paths';
import { readSpeechSettings } from './settings';
import { LocalSpeechError, NOT_SET_UP, SpeechWorker } from './worker';

const EXTENSION: Record<string, string> = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/mpeg': 'mp3' };

const worker = processShared('speech.worker', () => new SpeechWorker());

/**
 * Transcribes a recording on this Mac with the set-up Whisper runtime. The audio is written to a folder under
 * Codoptic's state folder, read by the worker, and deleted before this returns. Nothing is sent anywhere else.
 */
export async function transcribeOnMac(recording: { bytes: Uint8Array; mime: string }, opts: { signal?: AbortSignal } = {}): Promise<string> {
  const python = venvPython();
  if (!existsSync(python)) throw new LocalSpeechError('not-set-up', NOT_SET_UP);
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) throw new LocalSpeechError('no-ffmpeg', 'FFmpeg is needed to read this recording. Install it with brew install ffmpeg, then try again.');
  const script = workerScript();
  if (!existsSync(script)) throw new LocalSpeechError('failed', 'The speech worker file is missing from the Codoptic folder. Reinstall Codoptic.');

  const backend = backendForThisMac();
  const model = readSpeechSettings().model ?? (await foundModel(backend)) ?? SMALL_MODEL[backend].repo;
  const tempRoot = path.join(whisperDir(), 'tmp');
  await mkdir(tempRoot, { recursive: true });
  const folder = await mkdtemp(path.join(tempRoot, 'rec-'));
  const file = path.join(folder, `speech.${EXTENSION[recording.mime] ?? 'webm'}`);
  try {
    await writeFile(file, recording.bytes, { mode: 0o600 });
    return await worker.transcribe({
      command: python,
      args: [script, '--backend', backend, '--model', model, '--ffmpeg', ffmpeg, '--idle-seconds', '300'],
      key: `${backend}|${model}`,
      file,
      signal: opts.signal,
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** With no model chosen: one already on this Mac, a turbo one first because it is quick and accurate. */
async function foundModel(backend: Backend): Promise<string | null> {
  const { usable } = await findModels({ backend });
  return (usable.find((model) => /turbo/i.test(model.name)) ?? usable[0])?.path ?? null;
}

/** A tenth of a second of silence, as a WAV file. */
function silence(): Uint8Array {
  const samples = 1_600;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

/** Loads the model before the first real recording, which would otherwise wait for it. Does nothing when speech is in the cloud. */
export async function warmLocalSpeech(): Promise<void> {
  if (readSpeechSettings().engine !== 'mac') return;
  await transcribeOnMac({ bytes: silence(), mime: 'audio/wav' }).catch(() => undefined);
}

export function stopLocalSpeech(): void {
  worker.stop();
}
