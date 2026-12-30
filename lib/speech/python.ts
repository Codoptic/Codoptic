import { execFile } from 'node:child_process';

/** Tried in this order. python3 comes last: on some Macs it is a release too new for the speech packages. */
export const PYTHON_CANDIDATES = ['python3.12', 'python3.13', 'python3.11', 'python3'] as const;
const MINIMUM = [3, 9] as const;

export interface PythonChoice {
  command: string;
  version: string;
}

/** Runs a command and returns its first line of stdout, or null when the command is missing or fails. */
export type Probe = (command: string, args: string[]) => Promise<string | null>;

function searchPath(): string {
  return [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(':');
}

export const probeCommand: Probe = (command, args) =>
  new Promise((resolve) => {
    execFile(command, args, { timeout: 15_000, env: { ...process.env, PATH: searchPath() } }, (error, stdout) => {
      if (error) return resolve(null);
      resolve(stdout.split('\n')[0]?.trim() || null);
    });
  });

/** The first candidate that runs and is at least Python 3.9, or null. */
export async function choosePython(probe: Probe = probeCommand): Promise<PythonChoice | null> {
  for (const command of PYTHON_CANDIDATES) {
    const out = await probe(command, ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])']);
    const match = out?.match(/^(\d+)\.(\d+)$/);
    if (!match) continue;
    const [major, minor] = [Number(match[1]), Number(match[2])];
    if (major > MINIMUM[0] || (major === MINIMUM[0] && minor >= MINIMUM[1])) return { command, version: `${major}.${minor}` };
  }
  return null;
}
