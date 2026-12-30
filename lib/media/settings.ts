import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { mediaRoot } from './store';

export interface MediaSettings {
  /** The local picture runner's address, on this Mac only. */
  localEndpoint?: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** A local address only: the picture runner must be on this Mac. Returns the cleaned address, or an error in plain words. */
export function checkLocalEndpoint(value: string): { ok: true; value: string } | { ok: false; error: string } {
  const text = value.trim();
  if (!text) return { ok: true, value: '' };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: 'Give the runner\'s address, such as http://127.0.0.1:8190.' };
  }
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) return { ok: false, error: 'The local runner must be on this Mac: use 127.0.0.1 or localhost.' };
  return { ok: true, value: `${url.protocol}//${url.host}` };
}

const file = (root: string): string => path.join(root, 'settings.json');

export async function readMediaSettings(root: string = mediaRoot()): Promise<MediaSettings> {
  try {
    const value = JSON.parse(await readFile(file(root), 'utf8')) as MediaSettings;
    const checked = checkLocalEndpoint(typeof value.localEndpoint === 'string' ? value.localEndpoint : '');
    return checked.ok && checked.value ? { localEndpoint: checked.value } : {};
  } catch {
    return {};
  }
}

export async function saveMediaSettings(change: MediaSettings, root: string = mediaRoot()): Promise<MediaSettings> {
  const checked = checkLocalEndpoint(change.localEndpoint ?? '');
  if (!checked.ok) throw new Error(checked.error);
  const next: MediaSettings = checked.value ? { localEndpoint: checked.value } : {};
  await mkdir(root, { recursive: true, mode: 0o700 });
  await writeFile(file(root), `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return next;
}
