/**
 * get_file: downloads one file from the internet into Tic's own download folder. Every hop of the address is checked as a public
 * address (assertPublicUrl, and the pinned fetch that connects only to a checked address). The file is kept as bytes: its type is
 * read from its first bytes, programs and scripts are refused, and nothing is opened or run. A partial file resumes after a break.
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { assertPublicUrl } from '@/lib/research/publicUrl';
import { createPinnedFetch } from '@/lib/code-space/runtime/mcp/ssrf';

/** Two gigabytes: the most one download may take. */
export const DOWNLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Free space kept back on the Mac after a download. */
export const DISK_MARGIN_BYTES = 512 * 1024 * 1024;
const MAX_HOPS = 5;
const HEAD_BYTES = 512;
/** Names that are programs or scripts: never kept, whatever their bytes say. */
const RUNNABLE_NAMES = /\.(sh|command|app|pkg|dmg|exe|bat|cmd|msi|jar|scpt|scptd|workflow|plist|dylib|so|bin|run|ps1|vbs|lnk)$/iu;
/** Folder under Tic's folder where downloads land. */
export const DOWNLOADS = 'downloads';

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface DownloadDeps {
  get?: Fetcher;
  /** Free bytes on the disk that holds this folder. */
  freeBytes?: (dir: string) => Promise<number>;
}

export type DownloadOutcome =
  | { ok: true; file: string; bytes: number; resumed: boolean; type: string }
  | { ok: false; why: string; stopped?: boolean };

const active = new Set<string>();

const liveFetch: Fetcher = createPinnedFetch({ publicHttp: true, timeoutMs: 60_000 });
const liveFree = async (dir: string) => {
  const info = await statfs(dir);
  return Number(info.bavail) * Number(info.bsize);
};

/** Where an unfinished download waits. It carries a mark of its address, so another address under the same name never adds to its bytes. */
export const partOf = (target: string, url: string): string => `${target}.${createHash('sha256').update(url).digest('hex').slice(0, 10)}.part`;

/** A file name a download may take: plain letters, digits, dots, dashes, spaces. No folders, no leading dot. */
export function safeName(value: string): string | undefined {
  const base = path.basename(value.trim());
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,119}$/u.test(base) || base.endsWith('.part')) return undefined;
  return base;
}

/** The kind of file a download is, read from its first bytes. Programs and scripts, and anything unknown and binary, are refused. */
export function sniffType(head: Uint8Array, name: string): { type: string } | { refuse: string } {
  const b = Buffer.from(head);
  const at = (offset: number, hex: string) => b.subarray(offset, offset + hex.length / 2).toString('hex') === hex;
  const text = b.toString('latin1');
  if (RUNNABLE_NAMES.test(name)) return { refuse: 'Tic does not keep programs or scripts from the internet.' };
  if (text.startsWith('#!')) return { refuse: 'That is a script, which Tic does not keep.' };
  if (at(0, '4d5a')) return { refuse: 'That is a Windows program, which Tic does not keep.' };
  if (at(0, '7f454c46')) return { refuse: 'That is a program, which Tic does not keep.' };
  if (['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe'].some((magic) => at(0, magic))) return { refuse: 'That is a program, which Tic does not keep.' };
  if (text.startsWith('%PDF-')) return { type: 'PDF' };
  if (at(0, '504b0304')) return { type: 'ZIP archive' };
  if (at(0, '89504e470d0a1a0a')) return { type: 'PNG picture' };
  if (at(0, 'ffd8ff')) return { type: 'JPEG picture' };
  if (text.startsWith('GIF87a') || text.startsWith('GIF89a')) return { type: 'GIF picture' };
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return { type: 'WEBP picture' };
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WAVE') return { type: 'WAV sound' };
  if (at(0, '1f8b')) return { type: 'gzip archive' };
  if (at(0, '377abcaf271c')) return { type: '7z archive' };
  if (text.startsWith('ID3') || at(0, 'fffb') || at(0, 'fff3')) return { type: 'MP3 sound' };
  if (text.slice(4, 8) === 'ftyp') return { type: 'MP4 or MOV video' };
  if (b.includes(0)) return { refuse: 'Tic cannot tell what kind of file this is, so it is not kept.' };
  return { type: 'text' };
}

/** The total size from the Content-Range header ("bytes 10-99/100"), or the Content-Length of a whole reply. */
function totalOf(response: Response, resumingFrom: number): number | undefined {
  const range = /\/(\d+)$/u.exec(response.headers.get('content-range') ?? '');
  if (range) return Number(range[1]);
  const length = Number(response.headers.get('content-length'));
  if (!Number.isFinite(length) || length <= 0) return undefined;
  return response.status === 206 ? resumingFrom + length : length;
}

/** Follows redirects by hand: every hop is checked as a public address before it is asked. */
async function fetchChecked(url: string, headers: Record<string, string>, get: Fetcher, signal?: AbortSignal): Promise<Response> {
  let at = url;
  for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
    assertPublicUrl(at);
    const response = await get(at, { redirect: 'manual', headers: { 'user-agent': 'Tic-download', ...headers }, signal });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      at = new URL(location, at).href;
      continue;
    }
    return response;
  }
  throw new Error('Too many redirects, so the file was not downloaded.');
}

/**
 * Downloads one file into the download folder under `root`. Resumes a partial file, refuses anything over two gigabytes or
 * without room for it, and keeps the file only when its bytes are a kind Tic may keep. Stops cleanly on Stop, keeping the part.
 */
export async function downloadFile(input: { url: string; name: string; root: string; signal?: AbortSignal }, deps: DownloadDeps = {}): Promise<DownloadOutcome> {
  const name = safeName(input.name);
  if (!name) return { ok: false, why: 'Give a plain file name, such as report.pdf.' };
  if (RUNNABLE_NAMES.test(name)) return { ok: false, why: 'Tic does not keep programs or scripts from the internet.' };
  try {
    assertPublicUrl(input.url);
  } catch (error) {
    return { ok: false, why: error instanceof Error ? error.message : 'That address cannot be downloaded.' };
  }
  const dir = path.join(input.root, DOWNLOADS);
  const target = path.join(dir, name);
  if (active.has(target)) return { ok: false, why: 'That file is already downloading.' };
  active.add(target);
  const part = partOf(target, input.url);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const existing = (await stat(part).catch(() => null))?.size ?? 0;
    const get = deps.get ?? liveFetch;
    const response = await fetchChecked(input.url, existing > 0 ? { range: `bytes=${existing}-` } : {}, get, input.signal);
    // A range the file already covers means it is whole: go on from its end.
    if (response.status === 416 && existing > 0) return finish(part, target, name, existing, true, input.root);
    if (!response.ok) return { ok: false, why: `The site did not give the file (status ${response.status}).` };
    const resuming = response.status === 206 && existing > 0;
    const total = totalOf(response, resuming ? existing : 0);
    if (total !== undefined && total > DOWNLOAD_MAX_BYTES) return { ok: false, why: 'That file is bigger than 2 GB, so Tic will not download it.' };
    if (!response.body) return { ok: false, why: 'The site sent no file.' };
    const free = await (deps.freeBytes ?? liveFree)(dir);
    const needed = (total ?? DOWNLOAD_MAX_BYTES) - (resuming ? existing : 0);
    if (free < needed + DISK_MARGIN_BYTES) return { ok: false, why: 'There is not enough free space on this Mac for that file.' };
    // A fresh start discards what was there; a resume appends to it.
    if (!resuming && existing > 0) await rm(part, { force: true });
    let written = resuming ? existing : 0;
    const sink = createWriteStream(part, { flags: resuming ? 'a' : 'w', mode: 0o600 });
    const reader = response.body.getReader();
    let stopped = false;
    try {
      for (;;) {
        if (input.signal?.aborted) { stopped = true; break; }
        const { done, value } = await reader.read();
        if (done) break;
        written += value.byteLength;
        if (written > DOWNLOAD_MAX_BYTES) {
          await reader.cancel().catch(() => undefined);
          sink.destroy();
          await rm(part, { force: true });
          return { ok: false, why: 'That file is bigger than 2 GB, so Tic stopped the download.' };
        }
        if (!sink.write(value)) await new Promise<void>((resolve) => sink.once('drain', () => resolve()));
      }
    } catch (error) {
      // A broken connection keeps the part, so the next request resumes it.
      sink.destroy();
      return { ok: false, why: error instanceof Error && error.name === 'AbortError' ? 'Stopped. The part downloaded so far is kept, and asking again resumes it.' : 'The connection broke. The part downloaded so far is kept, and asking again resumes it.', stopped: true };
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    await new Promise<void>((resolve, reject) => sink.end((error?: Error | null) => (error ? reject(error) : resolve())));
    if (stopped) return { ok: false, why: 'Stopped. The part downloaded so far is kept, and asking again resumes it.', stopped: true };
    return finish(part, target, name, written, resuming, input.root);
  } catch (error) {
    return { ok: false, why: error instanceof Error ? error.message : 'The file could not be downloaded.' };
  } finally {
    active.delete(target);
  }
}

/** Checks the bytes of a finished part, then keeps it under its name (or a numbered one when the name is taken). */
async function finish(part: string, target: string, name: string, bytes: number, resumed: boolean, root: string): Promise<DownloadOutcome> {
  // Only the first bytes are read: the file may be two gigabytes.
  const head = await (async () => {
    const handle = await open(part, 'r');
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  })().catch(() => new Uint8Array());
  const verdict = sniffType(head, name);
  if ('refuse' in verdict) {
    await rm(part, { force: true });
    return { ok: false, why: verdict.refuse };
  }
  const kept = await freeName(target);
  await rename(part, kept);
  return { ok: true, file: path.relative(root, kept), bytes, resumed, type: verdict.type };
}

/** The first name in the folder that is not taken: "a.pdf", then "a (2).pdf". */
async function freeName(target: string): Promise<string> {
  const { dir, name, ext } = path.parse(target);
  for (let n = 1; n < 1000; n += 1) {
    const candidate = n === 1 ? target : path.join(dir, `${name} (${n})${ext}`);
    if (!(await stat(candidate).catch(() => null))) return candidate;
  }
  throw new Error('There are too many files with that name.');
}
