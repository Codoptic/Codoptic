import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { typesCd } from './terminalInput';

/**
 * The folder a terminal's shell is in, followed from the cd, pushd and popd typed into it. `folder` is null when it cannot be
 * worked out (a variable, a substitution, a failed or conditional cd); a relative write is then not judged, and is asked.
 */
export interface FolderState {
  folder: string | null;
  previous: string | null;
  stack: Array<string | null>;
}

export function startFolder(start: string): FolderState {
  return { folder: start, previous: null, stack: [] };
}

export function unknownFolder(): FolderState {
  return { folder: null, previous: null, stack: [] };
}

/** Where the typed line leaves the shell. A line that does not change folder returns the state as it was. */
export async function followFolder(line: string, state: FolderState): Promise<FolderState> {
  if (!typesCd(line)) return state;
  // A pipe or a conditional may run the cd in a subshell, or not at all: the folder is then not known.
  if (/\|\||\||\(|\)|`/.test(line)) return { ...state, folder: null, previous: null };
  let current: FolderState = { folder: state.folder, previous: state.previous, stack: [...state.stack] };
  for (const segment of line.split(/&&|;/)) {
    const [program, ...args] = segment.trim().split(/\s+/).filter(Boolean);
    if (program === 'cd') {
      current = args.length > 1 ? unknownFolder() : await changeFolder(current, args[0] ?? '~');
    } else if (program === 'pushd') {
      if (args.length !== 1) return unknownFolder();
      current.stack.push(current.folder);
      current = await changeFolder(current, args[0]!);
    } else if (program === 'popd') {
      if (!current.stack.length) return unknownFolder();
      const next = current.stack.pop()!;
      current = { folder: next, previous: current.folder, stack: current.stack };
    }
  }
  return current;
}

async function changeFolder(state: FolderState, target: string): Promise<FolderState> {
  const failed: FolderState = { folder: null, previous: null, stack: state.stack };
  let dest: string;
  if (target === '-') {
    if (state.previous === null) return failed;
    dest = state.previous;
  } else {
    const word = target.replace(/^(["'])(.*)\1$/, '$2');
    // A variable, a substitution, a glob, or another user's home cannot be worked out here.
    if (/[$`*?[{]/.test(word) || /^~[^/]/.test(word)) return failed;
    const expanded = word === '~' || word.startsWith('~/') ? path.join(os.homedir(), word.slice(1)) : word;
    if (path.isAbsolute(expanded)) {
      dest = path.resolve(expanded);
    } else {
      if (state.folder === null) return failed;
      dest = path.resolve(state.folder, expanded);
    }
  }
  const stat = await fs.stat(dest).catch(() => null);
  // A cd to a folder that is not there fails, and then the shell stays where it was: that is not known here, so it counts as unknown.
  if (!stat?.isDirectory()) return failed;
  return { folder: dest, previous: state.folder, stack: state.stack };
}
