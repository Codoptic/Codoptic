import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';

/** SHA-256 of a file's bytes, read in pieces so a large file is never held whole. */
export function digestFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/** True when two paths are the same file (one inode), or hold the same bytes. */
export async function sameContent(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([lstat(a), lstat(b)]);
  if (x.dev === y.dev && x.ino === y.ino) return true;
  if (x.size !== y.size) return false;
  return (await digestFile(a)) === (await digestFile(b));
}
