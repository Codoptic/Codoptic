/**
 * Files a Tic tool result carries to the person: a picture, a document. One field for every tool (the document builder uses
 * it too). Only files inside Tic's own folder may be sent, checked by real path, so a link inside the folder cannot reach out.
 */
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { sniffImage } from '@/lib/media/sniff';
import type { TicFile } from './tool';

export const LIMITS_MB = {
  telegram: { photo: 10, document: 50 },
  slack: { file: 20 },
  whatsapp: { file: 16 },
  email: { file: 10 },
} as const;

export type FileChannel = keyof typeof LIMITS_MB;

const NAMES: Record<FileChannel, string> = { telegram: 'Telegram', slack: 'Slack', whatsapp: 'WhatsApp', email: 'email' };

export type CheckedFile = { ok: true; file: TicFile; bytes: Buffer; size: number; mime: string } | { ok: false; words: string };

/** The size limit that applies to this file on this channel, in MB. */
export function limitMb(channel: FileChannel, mime: string): number {
  if (channel === 'telegram') return mime.startsWith('image/') ? LIMITS_MB.telegram.photo : LIMITS_MB.telegram.document;
  if (channel === 'slack') return LIMITS_MB.slack.file;
  if (channel === 'whatsapp') return LIMITS_MB.whatsapp.file;
  return LIMITS_MB.email.file;
}

/** The file's name, cut to a plain file name. */
export function safeName(name: string): string {
  return path.basename(name).replace(/[\x00-\x1f\\/]/g, '_').slice(0, 120) || 'file';
}

/** Reads a file Tic may send. A picture's type comes from its bytes. Anything outside Tic's folder is refused. */
export async function checkTicFile(file: TicFile, folder: string): Promise<CheckedFile> {
  const root = await realpath(folder).catch(() => null);
  const real = await realpath(file.path).catch(() => null);
  if (!root || !real || !(real === root || real.startsWith(root + path.sep))) {
    return { ok: false, words: `${safeName(file.name)} is not in your Tic folder, so Tic does not send it.` };
  }
  const info = await stat(real).catch(() => null);
  if (!info || !info.isFile()) return { ok: false, words: `${safeName(file.name)} is not a file Tic can send.` };
  const bytes = await readFile(real);
  const type = sniffImage(bytes);
  const mime = type === 'png' ? 'image/png' : type === 'jpg' ? 'image/jpeg' : type === 'webp' ? 'image/webp' : type === 'gif' ? 'image/gif' : file.mime || 'application/octet-stream';
  return { ok: true, file: { ...file, name: safeName(file.name), mime }, bytes, size: bytes.length, mime };
}

/** Plain words for a file too large for a channel, saying where the file is kept. */
export function tooBigWords(file: TicFile, channel: FileChannel, sizeBytes: number, folder: string): string {
  const mb = (sizeBytes / (1024 * 1024)).toFixed(1);
  const rel = path.relative(folder, file.path) || safeName(file.name);
  return `${safeName(file.name)} is ${mb} MB, over the ${limitMb(channel, file.mime)} MB limit for ${NAMES[channel]}. It is kept in your Tic folder at ${rel}.`;
}
