/**
 * The real spoken length of each shot's line, read from the voice files already made (voice.ts writes one index file per line).
 * Nothing is spoken here: a line not yet spoken has no entry, and the screen keeps its estimate for it.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Project } from './types';
import type { Spoken } from './timeline';
import { voiceCacheKey, voiceFor, type SpokenFile } from './voice';

export async function cachedSpoken(project: Pick<Project, 'shots' | 'voice'>, opts: { cacheDir: string }): Promise<Spoken> {
  const voice = voiceFor(project.voice.name);
  const out: Spoken = {};
  for (const shot of project.shots) {
    const text = shot.line.trim();
    if (!text) continue;
    const key = voiceCacheKey({ text, voice, rate: project.voice.rate });
    const index = await readIndex(path.join(opts.cacheDir, 'speech', `${key}.json`));
    if (index) out[shot.id] = { seconds: index.seconds, words: index.words };
  }
  return out;
}

async function readIndex(file: string): Promise<SpokenFile | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as SpokenFile;
    return typeof parsed.seconds === 'number' && Array.isArray(parsed.words) ? parsed : null;
  } catch {
    return null;
  }
}
