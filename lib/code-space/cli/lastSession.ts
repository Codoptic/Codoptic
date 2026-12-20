import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '../runtime/atomicWrite';
import { withFileLock } from '../runtime/fileLock';

/**
 * The last `codoptic exec` session of each folder, so `--continue` picks up where the previous command stopped (parity with
 * `claude --continue` and `codex exec resume --last`). The conversation itself lives on the server under the session id;
 * this file only remembers which id a folder used last. It is a convenience: a missing or damaged file means "no earlier
 * session", and a write that fails never fails the run.
 */
const MAX_FOLDERS = 50;

interface Store {
  version: 1;
  folders: Record<string, { sessionId: string; at: number }>;
}

export function sessionsFilePath(env: Record<string, string | undefined> = process.env): string {
  return env.CODOPTIC_CLI_SESSIONS_FILE || path.join(os.homedir(), '.codoptic', 'cli-sessions.json');
}

async function folderKey(folder: string): Promise<string> {
  return fs.realpath(folder).catch(() => path.resolve(folder));
}

async function read(file: string): Promise<Store> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<Store>;
    if (parsed.version === 1 && parsed.folders && typeof parsed.folders === 'object') return { version: 1, folders: parsed.folders };
  } catch {
    // Missing or damaged: start again.
  }
  return { version: 1, folders: {} };
}

export async function lastSessionFor(file: string, folder: string): Promise<string | null> {
  const record = (await read(file)).folders[await folderKey(folder)];
  return record && typeof record.sessionId === 'string' && record.sessionId ? record.sessionId : null;
}

export async function rememberSession(file: string, folder: string, sessionId: string, at: number): Promise<void> {
  try {
    const key = await folderKey(folder);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await withFileLock(file, async () => {
      const store = await read(file);
      store.folders[key] = { sessionId, at };
      const kept = Object.entries(store.folders)
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, MAX_FOLDERS);
      await writeFileAtomic(file, `${JSON.stringify({ version: 1, folders: Object.fromEntries(kept) }, null, 2)}\n`, 0o600);
    });
  } catch {
    // Remembering is a convenience; the run already finished.
  }
}
