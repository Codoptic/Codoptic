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
    // Flushed to disk before the rename, so a power cut cannot leave the new name pointing at unwritten data (audit B-fsync).
    const handle = await fs.open(temp, 'w', mode ?? 0o666);
    try {
      await handle.writeFile(body, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
