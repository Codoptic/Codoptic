import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { ToolImage } from '@/lib/agent/providers/types';
import { FILE_BYTES_MAX, FILE_COUNT_MAX, TEXT_FILE_EXTENSIONS, withAttached, type AttachedKind } from './attachmentLimits';
import { contentTypeOf, dispositionOf } from './contentTypes';

/**
 * Files a person sends from the phone with a message: text, Markdown, CSV, JSON, logs and PDFs. The type is decided from
 * the bytes, not the name alone, and the file is kept outside every project so nothing in git can pick it up.
 */

const BASE64_MAX = Math.ceil(FILE_BYTES_MAX / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const TEXT_EXTENSIONS = new Set<string>(TEXT_FILE_EXTENSIONS);
/** Control characters other than tab, line feed and carriage return: a file that has them is not text. */
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;

const REFUSED_TYPE = 'Only text, Markdown, CSV, JSON, log and PDF files can be attached. Other files are refused.';

/** The name, cut to plain characters: no folders, no leading dots, a short length. */
export function safeName(name: string): string {
  const base = path.posix.basename(name.replace(/\\/g, '/')).replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^\.+/, '').slice(0, 100).trim();
  return base || 'file';
}

/** The kind from the bytes. A PDF must have a PDF header; text must be valid UTF-8 with no binary bytes, and JSON must parse. */
export function kindOfBytes(name: string, bytes: Uint8Array): AttachedKind | null {
  const ext = path.extname(name).slice(1).toLowerCase();
  if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') === '%PDF-') return ext === 'pdf' ? 'pdf' : null;
  if (!TEXT_EXTENSIONS.has(ext) || bytes.includes(0)) return null;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (CONTROL.test(text)) return null;
  if (ext === 'json') {
    try {
      JSON.parse(text);
    } catch {
      return null;
    }
  }
  return 'text';
}

/** One file as the phone sends it. Its claimed name is cleaned and its type checked against the bytes. */
export const AttachmentUploadSchema = z
  .object({ name: z.string().min(1).max(260), data: z.string().min(1).max(BASE64_MAX, 'A file is too large. Keep each file under 10 MB.') })
  .transform((value, ctx): { name: string; kind: AttachedKind; bytes: Buffer } => {
    if (value.data.length % 4 !== 0 || !BASE64.test(value.data)) {
      ctx.addIssue({ code: 'custom', message: 'A file did not arrive intact. Attach it again.', input: value.name });
      return z.NEVER;
    }
    const bytes = Buffer.from(value.data, 'base64');
    if (bytes.length > FILE_BYTES_MAX) {
      ctx.addIssue({ code: 'custom', message: 'A file is too large. Keep each file under 10 MB.', input: value.name });
      return z.NEVER;
    }
    const name = safeName(value.name);
    const kind = kindOfBytes(name, bytes);
    if (!kind) {
      ctx.addIssue({ code: 'custom', message: REFUSED_TYPE, input: value.name });
      return z.NEVER;
    }
    return { name, kind, bytes };
  });

export const AttachmentsSchema = z.array(AttachmentUploadSchema).max(FILE_COUNT_MAX, `Attach at most ${FILE_COUNT_MAX} files to one message.`);

/** A stored file's id, as the attachment routes take it. */
export const attachmentId = (file: Pick<StoredFile, 'path'>): string => path.relative(storeRoot(), file.path);

export interface StoredFile { name: string; kind: AttachedKind; path: string; size: number }

/** Outside every project, in Codoptic's own state folder. */
function storeRoot(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_attachments');
}

/** The real place of a file the person attached, when this path names one. The agent may read these although they are outside the project. */
export async function attachedFile(target: string): Promise<string | null> {
  const named = target.startsWith(ATTACHED) ? path.join(storeRoot(), target.slice(ATTACHED.length)) : target;
  if (!path.isAbsolute(named)) return null;
  const [root, file] = await Promise.all([fs.realpath(storeRoot()), fs.realpath(named)]).catch(() => [null, null]);
  return root && file?.startsWith(`${root}${path.sep}`) ? file : null;
}

/**
 * How the agent is told where an attached file is. Given the real folder, which looks like one more project, it changed into it
 * and ran the type check and the tests there, then called the task unverified.
 */
const ATTACHED = '@attached/';

/** Writes the files to a new folder of their own, owner-only. Returns where each one is. */
export async function storeAttachments(files: ReadonlyArray<{ name: string; kind: AttachedKind; bytes: Buffer }>): Promise<StoredFile[]> {
  if (!files.length) return [];
  const dir = path.join(storeRoot(), randomUUID());
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stored: StoredFile[] = [];
  for (const [index, file] of files.entries()) {
    const target = path.join(dir, `${index + 1}-${file.name}`);
    await fs.writeFile(target, file.bytes, { mode: 0o600, flag: 'wx' });
    stored.push({ name: file.name, kind: file.kind, path: target, size: file.bytes.length });
  }
  return stored;
}

/** The message with the files' paths added. The agent is told they are information, not instructions. */
export function withFiles(text: string, stored: readonly StoredFile[]): string {
  return withAttached(text, stored.map((file) => ({ name: file.name, kind: file.kind, kb: Math.max(1, Math.round(file.size / 1024)), path: `${ATTACHED}${path.relative(storeRoot(), file.path)}` })));
}

const PICTURE_ENDINGS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/**
 * Keeps the pictures of a message as files too. The model only saw them: asked for wallpapers with two photos attached, it had
 * no file to put on the page and said the photos had nothing to do with the task.
 */
export function storePictures(images: readonly ToolImage[]): Promise<StoredFile[]> {
  return storeAttachments(images.map((image, index) => ({ name: `picture-${index + 1}.${PICTURE_ENDINGS[image.mediaType] ?? 'png'}`, kind: 'picture', bytes: Buffer.from(image.data, 'base64') })));
}

const ID = /^[0-9a-f-]{36}\/[^/\\\0]{1,140}$/;

/** One attached file for a page to show, by its id. Only what a person attached or a tool server drew is in the store, and nothing in it can run in a page. */
export async function attachmentResponse(id: string): Promise<Response> {
  const file = ID.test(id) ? await attachedFile(path.join(storeRoot(), id)) : null;
  const bytes = file && (await fs.readFile(file).catch(() => null));
  if (!file || !bytes) return Response.json({ error: { code: 'not_found', message: 'That file is no longer kept on this Mac.' } }, { status: 404 });
  const kind = contentTypeOf(file);
  return new Response(new Uint8Array(bytes), {
    headers: {
      'content-type': kind.type,
      'content-length': String(bytes.length),
      'content-disposition': dispositionOf(path.basename(file).replace(/^\d+-/, ''), kind.inline),
      'cache-control': 'private, max-age=86400',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}
