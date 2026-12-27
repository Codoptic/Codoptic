import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { processShared } from '@/lib/processShared';

/** Largest file the editor opens or saves. */
export const MAX_EDITOR_FILE_BYTES = 8 * 1024 * 1024;

export function sha256Text(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export type ReadEditorResult =
  | { ok: true; content: string; hash: string; modifiedAt: number }
  | { ok: false; status: 413 | 415; error: string };

/** Reads a project file for the editor. Throws the file system's own error; the caller turns it into a public one. */
export async function readEditorFile(child: string): Promise<ReadEditorResult> {
  const info = await fs.stat(child);
  if (info.size > MAX_EDITOR_FILE_BYTES) {
    return { ok: false, status: 413, error: `File is too large to open (${Math.round(info.size / 1024 / 1024)} MiB; limit ${MAX_EDITOR_FILE_BYTES / 1024 / 1024} MiB).` };
  }
  const buffer = await fs.readFile(child);
  if (buffer.includes(0)) return { ok: false, status: 415, error: 'Binary files cannot be opened in Code Space yet.' };
  const content = buffer.toString('utf8');
  return { ok: true, content, hash: sha256Text(content), modifiedAt: (await fs.stat(child)).mtimeMs };
}

export interface SaveEditorInput {
  content: string;
  /** The hash the editor loaded. Required to overwrite a file that exists. */
  expectedHash?: string;
}

export type SaveEditorResult =
  | { ok: true; hash: string; savedAt: number }
  | { ok: false; status: 409 | 413; error: string; code?: 'CONFLICT'; currentHash?: string | null };

/** Saves to one file wait for each other, so the second of two sent together sees the first and is told of the conflict. */
const saving = processShared('fileSaves', () => new Map<string, Promise<unknown>>());
async function oneSaveAtATime<T>(file: string, work: () => Promise<T>): Promise<T> {
  const mine = (saving.get(file) ?? Promise.resolve()).then(work, work);
  saving.set(file, mine);
  try {
    return await mine;
  } finally {
    if (saving.get(file) === mine) saving.delete(file);
  }
}

/**
 * Writes an editor's text to a project file. Overwriting needs the hash the editor loaded, so a save can never silently discard
 * changes the agent or another tab made in the meantime. Throws the file system's own error; the caller makes it public.
 */
export async function saveEditorFile(child: string, input: SaveEditorInput): Promise<SaveEditorResult> {
  return oneSaveAtATime(child, async () => {
    let currentHash: string | null = null;
    try {
      currentHash = sha256Text(await fs.readFile(child, 'utf8'));
    } catch {
      currentHash = null;
    }
    if (Buffer.byteLength(input.content) > MAX_EDITOR_FILE_BYTES) {
      return { ok: false, status: 413, error: 'Content is too large to save from the editor.' };
    }
    // M12: overwriting an existing file needs the hash the editor loaded, so a save can never
    // silently discard changes the agent or another tab made in the meantime.
    if (currentHash && !input.expectedHash) {
      return { ok: false, status: 409, error: 'This file already exists. Reload it before saving so changes made elsewhere are not lost.', code: 'CONFLICT', currentHash };
    }
    if (input.expectedHash && currentHash && input.expectedHash !== currentHash) {
      return { ok: false, status: 409, error: 'File changed externally. Review the latest content before overwriting.', code: 'CONFLICT', currentHash };
    }
    await fs.mkdir(path.dirname(child), { recursive: true });
    const temp = `${child}.codoptic-${process.pid}-${Date.now()}.tmp`;
    try {
      await fs.writeFile(temp, input.content, 'utf8');
      await fs.rename(temp, child);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
    return { ok: true, hash: sha256Text(input.content), savedAt: Date.now() };
  });
}
