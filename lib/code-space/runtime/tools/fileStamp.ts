import { stat } from 'node:fs/promises';
import path from 'node:path';

/** A file's state, so a change that lands before the watch starts, or while the server is down, still counts. */
export async function stampOf(root: string, rel: string): Promise<string> {
  const found = await stat(path.join(root, rel)).catch(() => null);
  return found ? `${found.mtimeMs}:${found.size}` : 'none';
}
