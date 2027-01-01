import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInsideReal } from '@/lib/code-space/runtime/realPath';

/**
 * A reviewer moved itself to the home folder, `npm test` found no package there, and it searched the whole disk for a project it was
 * already in: two of the four minutes of a small check (2 January 2027). Its brief says never to do that, which was not enough.
 */

const placeOf = (word: string): string => {
  const bare = word.replace(/^(['"])(.*)\1$/, '$2');
  return path.resolve('/', bare.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, os.homedir()));
};

/** True when the line has `find` go through the whole disk, every home folder or this one. */
export function searchesWholeDisk(line: string): boolean {
  for (const [, words] of line.matchAll(/(?:^|[;&|(]\s*)(?:sudo\s+)?find\s+((?:-[HLPEXdsx]+\s+)*(?:(?!-)[^\s;|&()]+\s*)+)/g)) {
    for (const word of words!.trim().split(/\s+/)) {
      if (word.startsWith('-') || !/^['"]?(?:\/|~|\$HOME|\$\{HOME\})/.test(word)) continue;
      const place = placeOf(word);
      if (place === '/' || place === os.homedir() || place === path.dirname(os.homedir())) return true;
    }
  }
  return false;
}

/** Where the line's opening `cd` really took it, when that is outside the project; null otherwise, and when the folder is not there. */
export function leftTheProject(line: string, cwd: string, roots: readonly string[]): string | null {
  const word = /^\s*cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/.exec(line)?.[1];
  if (!word) return null;
  const bare = word.replace(/^(['"])(.*)\1$/, '$2');
  const place = /^(?:\/|~|\$HOME|\$\{HOME\})/.test(bare) ? placeOf(word) : path.resolve(cwd, bare);
  if (roots.some((root) => isInsideReal(root, place))) return null;
  return statSync(place, { throwIfNoEntry: false })?.isDirectory() ? place : null;
}

export const DISK_SEARCH_HELD = 'Held once, nothing was run: this searches the whole disk. The project is the folder your commands already start in, and every path is relative to it: run the command without cd, or see what is there with list_files. If you really need something elsewhere on this computer, send the same command again.';

export const outsideNote = (place: string) => `[This ran in ${place}, which is not the project. Commands start in the project folder: leave out the cd.]`;
