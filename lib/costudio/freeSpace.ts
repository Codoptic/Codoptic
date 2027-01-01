/**
 * Checks that the disk has room before a film or a clip is made, so a full disk is said in plain words at the start, not as a
 * half-written file or a failed ffmpeg line in the middle. Pure apart from the one disk read, which a test can replace.
 */
import { statfs } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const GB = 1024 * 1024 * 1024;
/** A film's pieces, joined film and music come to a few gigabytes for a long film at final quality. */
export const FILM_NEEDS_BYTES = 3 * GB;
/** A clip is at most about 250 MB, plus its work file. */
export const CLIP_NEEDS_BYTES = 2 * GB;
/** A spoken line is a few hundred kilobytes; a start picture is a frame of a clip, a few megabytes. Room for a few of them is asked. */
export const SMALL_FILE_NEEDS_BYTES = 64 * 1024 * 1024;

export const LOW_SPACE_WORDS = 'This Mac is low on disk space. Free some space, then try again. Nothing was changed.';

let forTests: number | null = null;

/** Gives every check this much free space, so a test passes or fails on what it tests and not on the disk it runs on. Null: the real disk. */
export function setFreeBytesForTests(bytes: number | null): void {
  forTests = bytes;
}

/** Free bytes on the disk that holds `dir`, or null when it cannot be read. The nearest folder that exists is asked. */
export async function freeBytesAt(dir: string): Promise<number | null> {
  if (forTests !== null) return forTests;
  let here = dir;
  while (!existsSync(here) && path.dirname(here) !== here) here = path.dirname(here);
  try {
    const info = await statfs(here);
    return Number(info.bavail) * Number(info.bsize);
  } catch {
    return null;
  }
}

/** The plain words that refuse the start, or null when there is room. Unknown room is not refused: the job still runs. */
export function lowSpaceWordsFor(freeBytes: number | null, needBytes: number): string | null {
  if (freeBytes === null) return null;
  return freeBytes < needBytes ? LOW_SPACE_WORDS : null;
}
