/**
 * The Seatbelt profile for one script Tic wrote. Writes only in Tic's own folder and a private temporary folder. Reads only
 * there, and what the interpreter itself needs: the rest of the Mac's files, which includes the home folder, /tmp and the
 * other temporary folders, are refused. No network, no starting of other apps (open, osascript, anything in Applications), and no
 * talking to the Mac's other services: without that rule a script could read the clipboard (measured 31 Dec 2026) and ask the Mac
 * to open an address, which would carry words out.
 *
 * Measured on this Mac (31 Dec 2026): with a deny on file-read-data and an allow on file-read* the allow does not win, so the
 * allow names file-read-data and file-read-metadata explicitly. Both Python and Node start under this profile.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { quoted, spellings } from '@/lib/code-space/runtime/sandboxPaths';

export interface ScriptProfileInput {
  /** Tic's own folder: the script runs here, and what it makes stays here. */
  folder: string;
  /** The private temporary folder of this one run. */
  tmp: string;
  /** Where the interpreter lives, read so it can start. */
  interpreterPrefix: string;
  /** Where installed packages are. Read only: an install runs them outside the sandbox, so a script must never change them. */
  packages?: string;
}

/** Folders whose files a script may never read. Tic's own folder and the run's folder are allowed back after these. */
const UNREADABLE = ['/Users', '/private/tmp', '/tmp', '/Volumes', '/private/var/folders'];
/** Apps a script may never start. */
const NO_APPS = ['/usr/bin/open', '/usr/bin/osascript'];
const NO_APP_FOLDERS = ['/Applications', '/System/Applications'];

const subpaths = (dirs: string[]): string => dirs.flatMap(spellings).map((dir) => `(subpath "${quoted(dir)}")`).join(' ');

/** The profile text. Last matching rule wins, so each allowance comes after the denials it reopens. */
export function buildScriptProfile(input: ScriptProfileInput): string {
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny mach-lookup)',
    '(deny mach-register)',
    '(deny lsopen)',
    '(deny appleevent-send)',
    '(deny job-creation)',
    '(deny signal (target others))',
    '(deny file-write*)',
    `(allow file-write* ${subpaths([input.folder, input.tmp])} (literal "/dev/null"))`,
    `(deny file-read-data ${subpaths(UNREADABLE)})`,
    `(allow file-read-data file-read-metadata ${subpaths([input.folder, input.tmp, input.interpreterPrefix, ...(input.packages ? [input.packages] : [])])})`,
    `(deny process-exec ${NO_APPS.map((app) => `(literal "${quoted(app)}")`).join(' ')} ${subpaths(NO_APP_FOLDERS)})`,
  ].join('\n');
}

/**
 * The folder the interpreter sits in, two levels up from its real file (for example /usr for /usr/bin/python3), so it and its
 * libraries can be read. Never the root or the home folder: a shorter path falls back to the interpreter's own folder.
 */
export function interpreterPrefixOf(command: string, home: string): string {
  let real: string;
  try {
    real = realpathSync(command);
  } catch {
    real = command;
  }
  const up = path.dirname(path.dirname(real));
  const house = path.resolve(home);
  // The root, the home folder and any folder above home would open the person's files to the script.
  const bad = up === '/' || house === up || house.startsWith(up + path.sep);
  return bad ? path.dirname(real) : up;
}
