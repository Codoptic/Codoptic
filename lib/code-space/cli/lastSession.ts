import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecretText } from '../../security/secrets';
import { writeFileAtomic } from '../runtime/atomicWrite';
import { withFileLock } from '../runtime/fileLock';

/**
 * The last `codoptic exec` session of each folder, so `--continue` picks up where the previous command stopped (parity with
 * `claude --continue` and `codex exec resume --last`). The conversation itself lives on the server under the session id;
 * this file only remembers which id a folder used last. It is a convenience: a missing or damaged file means "no earlier
 * session", and a write that fails never fails the run.
 */
const MAX_FOLDERS = 50;
const MAX_HISTORY = 20;
const PROMPT_CHARS = 120;

interface HistoryItem {
  sessionId: string;
  at: number;
  firstPrompt: string;
  /** The session's newest run on the server, so `codoptic rewind` knows which run to go back to. */
  runId?: string;
}

interface Store {
  version: 1;
  folders: Record<string, { sessionId: string; at: number; history?: HistoryItem[] }>;
}

export interface SessionListing extends HistoryItem {
  folder: string;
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

/** The newest run a folder's sessions made, for `codoptic rewind`. A session whose run never reached the server is skipped. */
export async function lastRunFor(file: string, folder: string): Promise<string | null> {
  const record = (await read(file)).folders[await folderKey(folder)];
  for (const item of record?.history ?? []) if (item && typeof item.runId === 'string' && item.runId) return item.runId;
  return null;
}

/** One line, no control characters, at most PROMPT_CHARS: the list shows what a conversation opened with, not the whole prompt. */
function oneLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > PROMPT_CHARS ? `${flat.slice(0, PROMPT_CHARS - 1)}…` : flat;
}

export async function rememberSession(file: string, folder: string, sessionId: string, at: number, prompt = '', runId = ''): Promise<void> {
  try {
    const key = await folderKey(folder);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await withFileLock(file, async () => {
      const store = await read(file);
      const earlier = store.folders[key]?.history ?? [];
      const known = earlier.find((item) => item.sessionId === sessionId);
      // A later turn of a session moves it to the top and keeps the prompt that opened it.
      const history = [{ sessionId, at, firstPrompt: known?.firstPrompt ?? oneLine(redactSecretText(prompt)), ...(runId || known?.runId ? { runId: runId || known?.runId } : {}) }, ...earlier.filter((item) => item.sessionId !== sessionId)].slice(0, MAX_HISTORY);
      store.folders[key] = { sessionId, at, history };
      const kept = Object.entries(store.folders)
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, MAX_FOLDERS);
      await writeFileAtomic(file, `${JSON.stringify({ version: 1, folders: Object.fromEntries(kept) }, null, 2)}\n`, 0o600);
    });
  } catch {
    // Remembering is a convenience; the run already finished.
  }
}

/** A folder's sessions, newest first; with `folder` null, every remembered folder's. A file from before the history holds one per folder. */
export async function listSessions(file: string, folder: string | null): Promise<SessionListing[]> {
  const store = await read(file);
  const keys = folder === null ? Object.keys(store.folders) : [await folderKey(folder)];
  const out: SessionListing[] = [];
  for (const key of keys) {
    const record = store.folders[key];
    if (!record) continue;
    const history = Array.isArray(record.history) && record.history.length ? record.history : record.sessionId ? [{ sessionId: record.sessionId, at: record.at, firstPrompt: '' }] : [];
    for (const item of history) {
      if (item && typeof item.sessionId === 'string' && item.sessionId) out.push({ folder: key, sessionId: item.sessionId, at: Number(item.at) || 0, firstPrompt: typeof item.firstPrompt === 'string' ? redactSecretText(item.firstPrompt) : '' });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

function ago(now: number, at: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** The text `codoptic sessions` prints. */
export function formatSessions(items: SessionListing[], all: boolean, now: number): string {
  if (!items.length) return 'No earlier sessions. Run codoptic exec "<prompt>" first.\n';
  const lines = items.map((item) => {
    const where = all ? `  ${item.folder}` : '';
    return `${item.sessionId}  ${ago(now, item.at).padEnd(11)}  ${item.firstPrompt || '(no prompt recorded)'}${where}`;
  });
  return `${lines.join('\n')}\n\nContinue one with: codoptic exec --resume <id> "<prompt>"  (or --continue for the newest in this folder)\n`;
}
