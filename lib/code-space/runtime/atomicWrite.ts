import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Replace a file in one step: write a temporary file beside it, then rename it over the target.
 *
 * Root Cause vs Logic: fs.writeFile truncates before it writes, so a reader that arrives in between
 * sees an empty file. Three agent runs starting together read the run store while another run was
 * rewriting it, and one failed at once with "Unexpected end of JSON input". A rename is atomic on
 * one filesystem, so a reader sees either the old file or the new one.
 */
export async function writeFileAtomic(target: string, body: string, mode?: number): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temp, body, mode === undefined ? 'utf8' : { encoding: 'utf8', mode });
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
