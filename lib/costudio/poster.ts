/**
 * The start picture: the frame a film opens on, on the start page and as the share picture. A still is its own picture. A clip
 * gives one frame at the chosen time, counted from the clip's own start (so a trimmed start is kept). Frames are cached by the
 * clip's hash and the time, so asking again costs nothing. Without a chosen frame, the first shot with a still is used, as before.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { ffmpegPath } from './exec';
import { SMALL_FILE_NEEDS_BYTES, freeBytesAt, lowSpaceWordsFor } from './freeSpace';
import type { Project, Shot, Take } from './types';

const execFileAsync = promisify(execFile);

export interface StartPicture {
  shot: Shot;
  take: Take;
  /** Seconds into the shot. Only a clip is read at a time; a still is its own picture. */
  at: number;
}

/** The picture of a shot: its clip when it has one, else its still (the same choice the film makes). */
function pictureOf(shot: Shot): Take | undefined {
  const id = shot.clip ?? shot.still;
  return id ? shot.takes.find((t) => t.id === id) : undefined;
}

export function startPicture(project: Project): StartPicture | null {
  const chosen = project.poster ? project.shots.find((s) => s.id === project.poster!.shot) : undefined;
  if (chosen) {
    const take = pictureOf(chosen);
    if (take) return { shot: chosen, take, at: take.kind === 'clip' ? project.poster!.at : 0 };
  }
  const first = project.shots.find((s) => s.still);
  const take = first?.takes.find((t) => t.id === first.still);
  return first && take ? { shot: first, take, at: 0 } : null;
}

export function posterKey(asset: string, clipSeconds: number): string {
  return createHash('sha256').update(JSON.stringify(['poster-v1', asset, clipSeconds.toFixed(3)])).digest('hex').slice(0, 24);
}

/**
 * The file to show for the start picture: a still's own file, or a frame of a clip made once and kept in `workDir/posters`.
 * Null when there is no picture or its file is missing.
 */
export async function posterFile(
  project: Project,
  assetPath: (id: string) => string | null,
  workDir: string,
  opts: { make?: boolean; freeBytes?: (dir: string) => Promise<number | null> } = {},
): Promise<string | null> {
  const start = startPicture(project);
  if (!start) return null;
  const source = assetPath(start.take.asset);
  if (!source) return null;
  if (start.take.kind === 'still') return source;
  // The clip's own time: the trimmed start of the shot, plus the time chosen inside it, kept inside the clip.
  const length = start.take.seconds ?? 0;
  const clipTime = Math.min(Math.max(0, (start.take.trimFrom ?? 0) + start.at), Math.max(0, length - 0.05));
  const out = path.join(workDir, 'posters', `${posterKey(start.take.asset, clipTime)}.png`);
  const existing = await fs.stat(out).then(() => true, () => false);
  if (existing) return out;
  // Only asked for when the picture is made: the start list reads what exists and makes the rest after it is shown.
  if (opts.make === false) return null;
  // A full disk is said in words, and no frame is written.
  const low = lowSpaceWordsFor(await (opts.freeBytes ?? freeBytesAt)(workDir), SMALL_FILE_NEEDS_BYTES);
  if (low) throw new Error(low);
  await fs.mkdir(path.dirname(out), { recursive: true });
  const tmp = `${out}.${process.pid}.tmp.png`;
  try {
    await execFileAsync(ffmpegPath(), ['-hide_banner', '-nostats', '-loglevel', 'error', '-y', '-ss', clipTime.toFixed(3), '-i', source, '-frames:v', '1', tmp], { timeout: 120_000 });
    await fs.rename(tmp, out);
  } catch {
    await fs.rm(tmp, { force: true });
    return null;
  }
  return out;
}
