import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * A lock between processes that share one state folder (two servers on different ports, say). An in-process queue
 * cannot see the other process, so two of them reading, changing and writing the same file lost about half their
 * updates (QA pass 2). The lock is a file next to the target, created with `O_EXCL` so only one process can make it.
 *
 * It holds the owner's pid and a random token. A lock is taken over when its process no longer exists, or when nothing
 * has touched it for `staleMs` (a hung process). The owner removes the lock only if it still holds its own token, so a
 * body that outlived `staleMs` cannot delete the lock of whoever took over.
 */
export interface FileLockOptions {
  /** How long to wait for the lock before giving up. */
  timeoutMs?: number;
  /** A lock older than this is taken over, whatever its process is doing. */
  staleMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_STALE_MS = 15_000;

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** True when the lock at `lock` can be taken over: its owner is gone, or it has gone untouched for `staleMs`. */
async function isStale(lock: string, staleMs: number): Promise<{ stale: boolean; content: string }> {
  const [content, info] = await Promise.all([fs.readFile(lock, 'utf8').catch(() => null), fs.stat(lock).catch(() => null)]);
  if (content === null || !info) return { stale: false, content: '' };
  const pid = Number.parseInt(content.split(':')[0] ?? '', 10);
  return { stale: !processAlive(pid) || Date.now() - info.mtimeMs > staleMs, content };
}

export async function withFileLock<T>(target: string, body: () => Promise<T>, options: FileLockOptions = {}): Promise<T> {
  const lock = `${target}.lock`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  await fs.mkdir(path.dirname(lock), { recursive: true });
  const mine = `${process.pid}:${randomBytes(6).toString('hex')}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await fs.writeFile(lock, mine, { flag: 'wx' });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const { stale, content } = await isStale(lock, staleMs);
    // Take over only the lock that was judged: if another process already replaced it, leave the new one alone.
    if (stale && (await fs.readFile(lock, 'utf8').catch(() => null)) === content) await fs.rm(lock, { force: true }).catch(() => undefined);
    else if (Date.now() > deadline) throw new Error(`Could not get the lock on ${path.basename(target)}: another process has held it for ${Math.round(timeoutMs / 1000)} s.`);
    else await new Promise((resolve) => setTimeout(resolve, 2 + Math.random() * 8));
  }
  try {
    return await body();
  } finally {
    // Only our own lock: a body that ran past the stale time may have lost it to another process.
    if ((await fs.readFile(lock, 'utf8').catch(() => null)) === mine) await fs.rm(lock, { force: true }).catch(() => undefined);
  }
}
