/**
 * Files that Tic's browser moves in and out of Tic's own folder. A downloaded name is cut to its last part, so a path inside
 * a name never leaves the folder. An upload takes a plain name only, found inside the folder, and never a secrets file.
 */
import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isSecretFilePath } from '@/lib/code-space/runtime/repoMap';

export const DOWNLOADS = 'Downloads';
const NAME_MAX = 120;

/** A safe file name for what a site offered: its last part only, no control characters, never hidden or empty. */
export function safeFileName(offered: string): string {
  const last = offered.split(/[\\/]+/).pop() ?? '';
  const clean = last.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^[.\s]+/, '').trim().slice(0, NAME_MAX);
  return clean || 'download';
}

/** Where a download goes: a name in Tic's Downloads folder that no file already has. */
export async function freeName(dir: string, name: string): Promise<string> {
  const { name: stem, ext } = path.parse(name);
  for (let count = 1; ; count += 1) {
    const candidate = count === 1 ? name : `${stem} (${count})${ext}`;
    const taken = await lstat(path.join(dir, candidate)).then(() => true, () => false);
    if (!taken) return candidate;
  }
}

export type Upload = { ok: true; full: string; name: string; bytes: number } | { ok: false; why: string };

/** A file to upload: the name only, as file_list shows it, inside the Tic folder, and not a secrets file. */
export async function uploadFile(folder: string, name: string): Promise<Upload> {
  const plain = name.trim();
  if (!plain || plain === '.' || plain === '..' || plain !== path.basename(plain) || /[\\/]/.test(plain)) {
    return { ok: false, why: 'Give only the file name, such as report.pdf, as file_list shows it. Paths are not used.' };
  }
  if (isSecretFilePath(plain)) return { ok: false, why: 'That looks like a file with passwords or keys in it, so Tic will not send it.' };
  const base = await realpath(folder).catch(() => path.resolve(folder));
  const link = path.join(base, plain);
  const info = await lstat(link).catch(() => null);
  if (!info) return { ok: false, why: `There is no file called ${plain} in the Tic folder.` };
  const real = await realpath(link).catch(() => null);
  if (!real || !(real.startsWith(base + path.sep))) return { ok: false, why: 'That file is outside the Tic folder.' };
  const size = await stat(real);
  if (!size.isFile()) return { ok: false, why: `${plain} is not a file.` };
  return { ok: true, full: real, name: plain, bytes: size.size };
}

/** A size for a person to read: bytes, kilobytes or megabytes. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
