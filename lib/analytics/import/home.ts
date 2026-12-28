import os from 'node:os';
import path from 'node:path';

/** The folder the other agents keep their logs in. Tests point it at a fixture folder; nothing under a test reads the real home. */
export const importHome = (): string => process.env.CODOPTIC_IMPORT_HOME || os.homedir();

/** Shows a path with the home folder as ~, so the screen never needs the full path. */
export function displayPath(absolute: string): string {
  const home = importHome();
  return absolute === home || absolute.startsWith(`${home}${path.sep}`) ? `~${absolute.slice(home.length)}` : absolute;
}
