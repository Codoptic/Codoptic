import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { stateFolder } from '@/lib/plugins/files';
import type { CardToolResult } from '@/lib/code-space/runtime/mcp/session';
import { MAX_CARD_HTML_BYTES } from './constants';

/**
 * What a card needs once its tool has run: the page (kept once for each content hash) and the whole answer of that run. Both are
 * files under the state folder, named by their hash, so a reload or a restart opens the card without the app running. Server only.
 * A file whose content does not match its name is not read.
 */
const HASH = /^[a-f0-9]{64}$/;
/** The largest answer kept for a card. A bigger answer is not kept: its card then needs the app running. */
export const MAX_KEPT_RESULT_BYTES = 4 * 1024 * 1024;

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function folderOf(kind: 'html' | 'results'): string {
  return path.join(stateFolder(), 'mcp-apps', kind);
}

async function writeOnce(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    await fs.access(file);
    return;
  } catch {
    // Not there yet: written below, then moved into place so a reader never sees half a file.
  }
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(temp, text, { mode: 0o600 });
  await fs.rename(temp, file);
}

/** Keeps a card's page. Returns its hash, or null when it is over the card size limit. */
export async function storeCardHtml(html: string): Promise<string | null> {
  if (Buffer.byteLength(html, 'utf8') > MAX_CARD_HTML_BYTES) return null;
  const hash = sha256(html);
  await writeOnce(path.join(folderOf('html'), `${hash}.html`), html);
  return hash;
}

/** The addresses a kept page declared, beside it (the same name with .network.json). Written only when there are some. */
export async function storeCardNetwork(hash: string, hosts: readonly string[]): Promise<void> {
  if (!HASH.test(hash) || hosts.length === 0) return;
  await writeOnce(path.join(folderOf('html'), `${hash}.network.json`), JSON.stringify({ hosts }));
}

export async function loadCardNetwork(hash: string): Promise<string[]> {
  if (!HASH.test(hash)) return [];
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(folderOf('html'), `${hash}.network.json`), 'utf8')) as { hosts?: unknown };
    return Array.isArray(parsed.hosts) ? parsed.hosts.filter((host): host is string => typeof host === 'string') : [];
  } catch {
    return [];
  }
}

/** Reads a kept page. Null when it is missing, malformed, or its content no longer matches its hash. */
export async function loadCardHtml(hash: string): Promise<string | null> {
  if (!HASH.test(hash)) return null;
  try {
    const html = await fs.readFile(path.join(folderOf('html'), `${hash}.html`), 'utf8');
    return sha256(html) === hash ? html : null;
  } catch {
    return null;
  }
}

export const CUT_NOTE = 'The whole answer was larger than 4 MB, so only its first parts are kept. The app view shows what was kept.';

/**
 * The answer as it is kept. One over the limit keeps its first content parts that fit, with a note, and drops the rest (and the
 * structured data, which cannot be cut in a way that stays true). Under the limit it is kept whole.
 */
export function fitCardResult(result: CardToolResult): CardToolResult {
  const whole = JSON.stringify(result) ?? '';
  if (Buffer.byteLength(whole, 'utf8') <= MAX_KEPT_RESULT_BYTES) return result;
  const head = JSON.stringify({ content: [], isError: result.isError, note: CUT_NOTE }) ?? '';
  let used = Buffer.byteLength(head, 'utf8');
  const content: unknown[] = [];
  for (const part of Array.isArray(result.content) ? result.content : []) {
    const size = Buffer.byteLength(JSON.stringify(part) ?? 'null', 'utf8') + 1;
    if (used + size > MAX_KEPT_RESULT_BYTES) break;
    content.push(part);
    used += size;
  }
  return { content, isError: result.isError, note: CUT_NOTE };
}

/** Keeps the answer of one run (cut when it is over the limit). Returns its id, or null when it cannot be kept. */
export async function storeCardResult(result: CardToolResult): Promise<string | null> {
  const json = JSON.stringify(fitCardResult(result));
  if (json === undefined) return null;
  const id = sha256(json);
  await writeOnce(path.join(folderOf('results'), `${id}.json`), json);
  return id;
}

export async function loadCardResult(id: string): Promise<unknown | null> {
  if (!HASH.test(id)) return null;
  try {
    const json = await fs.readFile(path.join(folderOf('results'), `${id}.json`), 'utf8');
    return sha256(json) === id ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}
