import { execFile } from 'node:child_process';
import { analyzeShellCommand } from './shell/parse';

/**
 * What the shell says about a command it cannot read, such as one with a quote that is never closed; null when it can read it.
 *
 * No shell ever runs such a command, yet a person was asked to approve it, and an unattended run waited ten minutes for each: one reply
 * cited six checks that way (3 January 2027). Our own reading alone does not settle it, so the shell is asked too. With -n it only reads
 * the line and runs nothing.
 */
export async function unreadableCommand(line: string, shell: string): Promise<string | null> {
  const read = analyzeShellCommand(line);
  if (read.ok || !/^unbalanced\b/.test(read.reason)) return null;
  const said = await new Promise<string | null>((resolve) => {
    execFile(shell, ['-n', '-c', line], { timeout: 5_000, env: { PATH: process.env.PATH ?? '' } as unknown as NodeJS.ProcessEnv }, (error, _out, stderr) => {
      // A number is the shell's own exit code. Anything else (no such shell, out of time) says nothing about the command.
      resolve(error && typeof error.code === 'number' ? stderr.trim() : null);
    });
  });
  if (said === null) return null;
  return `Command not run: the shell cannot read it (${read.reason}), so a quote or bracket in it is never closed. Send it again complete${/\b(?:node|python3?)\b[^|;&]*\s-[ec]\b/.test(line) ? ', with the closing quote at the very end' : ''}.`;
}
