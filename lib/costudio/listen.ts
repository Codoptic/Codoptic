/**
 * Says one line in the film's voice, with the voice files of voice.ts, and keeps the sound as one of the film's files, so the
 * page plays it from the same address as a picture and a phone can hear it too. Nothing is sent anywhere.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { costudioRoot, readProject, storeAsset } from './store';
import { lineVoiceOf, speakLine, voiceToSpeak } from './voice';
import { ToolMissingError } from './exec';
import { SMALL_FILE_NEEDS_BYTES, freeBytesAt, lowSpaceWordsFor } from './freeSpace';

export interface ListenDeps {
  readProject: typeof readProject;
  storeAsset: typeof storeAsset;
  speak: typeof speakLine;
  workDir: (id: string) => string;
  /** Free bytes on the disk at a folder. Absent: the real disk is read. A test can replace it. */
  freeBytes?: (dir: string) => Promise<number | null>;
  /** The voice that really speaks for a chosen one. Absent: this Mac's own list decides. A test can replace it. */
  voiceToSpeak?: (wanted: string) => Promise<string>;
}

export const realListenDeps: ListenDeps = {
  readProject,
  storeAsset,
  speak: speakLine,
  workDir: (id) => path.join(costudioRoot(), 'work', id),
};

export type ListenResult =
  | { ok: true; asset: string; seconds: number }
  | { ok: false; why: 'gone' | 'failed'; error: string };

/**
 * Speaks one line and keeps it as a sound of the film. The same line in the same voice is made once. `voice` is a shot's own voice;
 * without it the film's voice is used. A voice this Mac does not have is spoken in the default voice, as the export does.
 */
export async function listenTo(id: string, text: string, deps: ListenDeps = realListenDeps, voice?: string): Promise<ListenResult> {
  const film = await deps.readProject(id);
  if (!film) return { ok: false, why: 'gone', error: 'There is no such film.' };
  // A full disk is said in words before the line is made; the film is not touched.
  const low = lowSpaceWordsFor(await (deps.freeBytes ?? freeBytesAt)(deps.workDir(id)), SMALL_FILE_NEEDS_BYTES);
  if (low) return { ok: false, why: 'failed', error: low };
  try {
    // The shot's voice, as the export says it: the player hears the same sound the film will have.
    const chosen = lineVoiceOf({ voice: voice ?? null }, film.voice.name);
    const made = await deps.speak(text.trim(), { voice: await (deps.voiceToSpeak ?? voiceToSpeak)(chosen), rate: film.voice.rate, cacheDir: deps.workDir(id) });
    const bytes = new Uint8Array(await fs.readFile(made.file));
    const saved = await deps.storeAsset(id, 'sound', bytes);
    if (!saved.ok) return { ok: false, why: 'failed', error: saved.reason };
    return { ok: true, asset: saved.hash, seconds: made.seconds };
  } catch (err) {
    const error = err instanceof ToolMissingError ? err.message : 'The voice could not speak this line. Check the voice in the film settings.';
    return { ok: false, why: 'failed', error };
  }
}
