import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { isSecretFilePath } from '@/lib/code-space/runtime/repoMap';
import { changesOf } from './changes';
import { isLive } from './inbox';

/**
 * A file a run made or changed, for the phone to view or save. Only a file in that run's own change record counts, and it
 * must still be inside the run's project once links are resolved. A secret is never sent, whatever the run changed.
 */

export const FILE_MAX_BYTES = 25 * 1024 * 1024;

const IMAGES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const TEXT = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'yaml', 'yml', 'xml', 'toml', 'ini', 'js', 'jsx', 'ts', 'tsx', 'css', 'scss', 'html', 'htm', 'svg', 'py', 'sh', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'sql', 'diff', 'patch']);

/** A type the browser may show. Anything else is served as a bare download, never as something the page could run. */
export function contentTypeOf(name: string): { type: string; inline: boolean; viewable: 'image' | 'pdf' | 'text' | null } {
  const ext = path.extname(name).slice(1).toLowerCase();
  if (IMAGES[ext]) return { type: IMAGES[ext]!, inline: true, viewable: 'image' };
  if (ext === 'pdf') return { type: 'application/pdf', inline: false, viewable: 'pdf' };
  // Text is sent as plain text, so an HTML or SVG file cannot run in the phone's origin.
  if (TEXT.has(ext)) return { type: 'text/plain; charset=utf-8', inline: false, viewable: 'text' };
  return { type: 'application/octet-stream', inline: false, viewable: null };
}

export type RunFile =
  | { ok: true; name: string; size: number; path: string; type: string; inline: boolean }
  | { ok: false; status: number; said: string };

const refuse = (status: number, said: string): RunFile => ({ ok: false, status, said });

/** The file, if this run may send it. `relative` is the path as the run's change record names it. */
export async function runFile(runId: string, relative: string): Promise<RunFile> {
  if (!relative || relative.length > 1_000 || relative.includes('\0') || path.isAbsolute(relative)) return refuse(400, 'That is not a file of this run.');
  const run = await readRunRecord(runId, isLive);
  if (!run) return refuse(404, 'That run is no longer in the list.');
  if (isLive(runId)) return refuse(409, 'The agent is still working. Open this file once it has finished.');
  const { files, waiting } = await changesOf(runId);
  if (waiting) return refuse(409, 'These changes are not written yet. Keep or undo them first.');
  const change = files.get(relative);
  if (!change || change.deleted) return refuse(404, 'The run did not leave that file.');
  if (isSecretFilePath(relative)) return refuse(403, 'That is a secret file, so it is not sent to a phone.');
  const root = await fs.realpath(run.projectRoot).catch(() => null);
  if (!root) return refuse(404, 'The project folder is not there.');
  const full = await fs.realpath(path.resolve(root, relative)).catch(() => null);
  if (!full) return refuse(404, 'That file is no longer there.');
  const inside = path.relative(root, full);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return refuse(403, 'That file is outside the project, so it is not sent.');
  if (isSecretFilePath(inside)) return refuse(403, 'That is a secret file, so it is not sent to a phone.');
  const info = await fs.stat(full).catch(() => null);
  if (!info?.isFile()) return refuse(404, 'That is not a file.');
  if (info.size > FILE_MAX_BYTES) return refuse(413, 'That file is larger than 25 MB, so it cannot be sent to a phone. Open it on your Mac.');
  const name = path.basename(full);
  const kind = contentTypeOf(name);
  return { ok: true, name, size: info.size, path: full, type: kind.type, inline: kind.inline };
}

/** A Content-Disposition that is ASCII-safe, with the real name encoded for browsers that read it. */
export function dispositionOf(name: string, inline: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
