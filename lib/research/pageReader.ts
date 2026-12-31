import { createPinnedFetch } from '@/lib/code-space/runtime/mcp/ssrf';
import type { PageRead } from './book';
import { assertPublicUrl } from './publicUrl';
import { DocumentNotRead, isPdfBytes, isZipBytes, PAGE_FILE_MAX_BYTES, readPdfPage, readWordPage, type DocumentPage } from './pageDocument';
import { isoDay } from './text';

/**
 * A plain fetch of a public page: robots.txt, then the HTML turned into text. A site that refuses (robots.txt, a 401, 403
 * or 429) is reported as blocked and is never worked around. The request leaves from this Mac, so every hop, robots.txt and
 * redirects included, goes to an address that was checked to be public first. The page is untrusted: everything here reads it
 * once from start to end, so no page can make it slow.
 */

/** The site does not allow this read. Other readers are not tried for it. */
export class PageBlocked extends Error {
  override readonly name = 'PageBlocked';
}

const USER_AGENT = 'Codoptic-research';
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 2_000_000;
const MAX_ROBOTS_BYTES = 500_000;
const MAX_HOPS = 5;

/** True when robots.txt lets this agent read the path. Rules for every agent (`*`) or for this one; the longest rule wins, and Allow wins a tie. */
export function robotsAllows(robots: string, path: string): boolean {
  const rules: Array<{ allow: boolean; pattern: string }> = [];
  let applies = false;
  let inRules = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === 'user-agent') {
      if (!inRules) applies = false;
      inRules = false;
      if (value === '*' || value.toLowerCase() === USER_AGENT.toLowerCase()) applies = true;
    } else if (field === 'allow' || field === 'disallow') {
      inRules = true;
      if (applies && value) rules.push({ allow: field === 'allow', pattern: value });
    }
  }
  let best: { allow: boolean; length: number } | null = null;
  for (const rule of rules) {
    if (!matches(rule.pattern, path)) continue;
    const length = rule.pattern.length;
    if (!best || length > best.length || (length === best.length && rule.allow)) best = { allow: rule.allow, length };
  }
  return best ? best.allow : true;
}

/** `*` stands for anything and a last `$` for the end. Read piece by piece, because the pattern comes from the site. */
function matches(pattern: string, path: string): boolean {
  const toEnd = pattern.endsWith('$');
  const pieces = (toEnd ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(pieces[0]!)) return false;
  let at = pieces[0]!.length;
  for (let i = 1; i < pieces.length; i++) {
    const piece = pieces[i]!;
    if (toEnd && i === pieces.length - 1) return path.length - piece.length >= at && path.endsWith(piece);
    const found = path.indexOf(piece, at);
    if (found < 0) return false;
    at = found + piece.length;
  }
  return !toEnd || at === path.length;
}

type Get = (url: string, init: RequestInit) => Promise<Response>;
const publicGet: Get = createPinnedFetch({ publicHttp: true, timeoutMs: TIMEOUT_MS });

/** The types a page read may open: text (also Markdown and CSV), a PDF, a Word file, and any type that may be one of these (the bytes decide). */
const READABLE = /^(?:text\/|application\/(?:xhtml\+xml|pdf|octet-stream|zip|x-zip-compressed|vnd\.openxmlformats-officedocument\.wordprocessingml\.document)|$)/i;
const WORD = /application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/i;
const TEXT_KINDS = /text\/|xhtml/i;

/** `get` is for tests. In use it refuses every address that is not public, and follows no redirect itself. */
export async function readPlainPage(url: string, signal?: AbortSignal, get: Get = publicGet): Promise<PageRead> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const init: RequestInit = {
    redirect: 'manual',
    headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/pdf;q=0.8,*/*;q=0.1', 'accept-encoding': 'gzip' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  };
  const mayRead = new Map<string, string>();
  let at = new URL(url);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    assertPublicUrl(at.href);
    if (!mayRead.has(at.origin)) mayRead.set(at.origin, await robotsOf(at.origin, get, init));
    if (!robotsAllows(mayRead.get(at.origin)!, `${at.pathname}${at.search}`)) throw new PageBlocked('robots.txt does not allow reading this page, so it was not read.');
    const res = await get(at.href, init);
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (next) {
      await res.body?.cancel().catch(() => undefined);
      at = new URL(next, at);
      continue;
    }
    if ([401, 403, 429].includes(res.status)) throw new PageBlocked(`The site answered ${res.status}, so the page was not read.`);
    if (!res.ok) throw new Error(`The page answered ${res.status}.`);
    const type = (res.headers.get('content-type') ?? '').trim();
    if (!READABLE.test(type)) throw new Error('The address is not a text page.');
    const { bytes, over } = await readBody(res);
    // The bytes say what the file is, whatever the header says: a PDF sent as text is still a PDF.
    if (isPdfBytes(bytes)) return pdfOf(bytes, over);
    if (isZipBytes(bytes) && (WORD.test(type) || /\.docx$/i.test(at.pathname))) return wordOf(bytes, over, at);
    if (!TEXT_KINDS.test(type) && !(type === '' && isTextBytes(bytes))) throw new Error('The address is not a text page.');
    const raw = new TextDecoder(charsetOf(type)).decode(bytes.subarray(0, MAX_BYTES));
    if (/html/i.test(type) || type === '') return htmlToPage(raw);
    return /markdown/i.test(type) || /\.md$/i.test(at.pathname) ? markdownOf(raw) : { title: null, text: raw, date: null };
  }
  throw new Error('The page redirects too many times.');
}

async function pdfOf(bytes: Buffer, over: boolean): Promise<PageRead> {
  if (over) throw new DocumentNotRead(`This PDF is larger than ${PAGE_FILE_MAX_BYTES >> 20} MB, so it was not read.`);
  return withDate(await readPdfPage(bytes));
}

async function wordOf(bytes: Buffer, over: boolean, at: URL): Promise<PageRead> {
  if (over) throw new DocumentNotRead(`This Word file is larger than ${PAGE_FILE_MAX_BYTES >> 20} MB, so it was not read.`);
  return withDate(await readWordPage(bytes, /\.docx$/i.test(at.pathname) ? decodeURIComponent(at.pathname.split('/').pop() ?? 'page.docx') : 'page.docx'));
}

/** A Markdown file's first heading is its title. The text is shown as written. */
function markdownOf(text: string): PageRead {
  const heading = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? null;
  return { title: heading && heading.length <= 120 ? heading : null, text, date: null };
}

const withDate = (page: DocumentPage): PageRead => ({ title: page.title, text: page.text, date: null });

const charsetOf = (type: string): string => {
  const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? 'utf-8';
  try {
    new TextDecoder(charset);
    return charset;
  } catch {
    // A character set this computer does not know.
    return 'utf-8';
  }
};

/** Plain text with no control characters in its first kilobyte: how a file sent with no type is told from a picture. */
const isTextBytes = (bytes: Uint8Array): boolean => bytes.subarray(0, 1024).every((byte) => byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte !== 127));

/** A site's robots.txt, following its own redirects. A site without one allows everything. */
async function robotsOf(origin: string, get: Get, init: RequestInit): Promise<string> {
  let at = new URL('/robots.txt', origin);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    assertPublicUrl(at.href);
    const res = await get(at.href, init);
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (next) {
      await res.body?.cancel().catch(() => undefined);
      at = new URL(next, at);
      continue;
    }
    if (res.ok) return readCapped(res, MAX_ROBOTS_BYTES);
    // The standard reads any 4xx as "no rules". Being told to slow down is not that.
    if (res.status >= 400 && res.status < 500 && res.status !== 429) return '';
    throw new Error(`robots.txt could not be checked (${res.status}), so the page was not read.`);
  }
  throw new Error('robots.txt redirects too many times, so the page was not read.');
}

/**
 * The body of a page, read up to the size its first bytes allow: a PDF or Word file up to 25 MB, anything else up to 2 MB.
 * `over` is set when the body is larger than the size allowed, so a file that is too big is said so rather than cut.
 */
async function readBody(res: Response): Promise<{ bytes: Buffer; over: boolean }> {
  if (!res.body) return { bytes: Buffer.alloc(0), over: false };
  const packed = res.headers.get('content-encoding')?.trim().toLowerCase() || 'identity';
  if (packed !== 'identity' && packed !== 'gzip') throw new Error(`The page is packed as ${packed}, which was not asked for.`);
  const body = packed === 'gzip' ? res.body.pipeThrough(new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>) : res.body;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let cap = -1;
  let over = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    total += value.byteLength;
    if (cap < 0 && total >= 5) {
      const head = Buffer.concat(chunks).subarray(0, 5);
      cap = isPdfBytes(head) || (head[0] === 0x50 && head[1] === 0x4b) ? PAGE_FILE_MAX_BYTES : MAX_BYTES;
    }
    if (cap >= 0 && total > cap) {
      over = true;
      break;
    }
  }
  await reader.cancel().catch(() => undefined);
  const bytes = Buffer.concat(chunks);
  return { bytes: over ? bytes.subarray(0, cap) : bytes, over };
}

async function readCapped(res: Response, most: number): Promise<string> {
  if (!res.body) return '';
  const packed = res.headers.get('content-encoding')?.trim().toLowerCase() || 'identity';
  if (packed !== 'identity' && packed !== 'gzip') throw new Error(`The page is packed as ${packed}, which was not asked for.`);
  const body = packed === 'gzip' ? res.body.pipeThrough(new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>) : res.body;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < most) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  const bytes = Buffer.concat(chunks).subarray(0, most);
  const charset = /charset=["']?([\w-]+)/i.exec(res.headers.get('content-type') ?? '')?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    // A character set this computer does not know.
    return new TextDecoder('utf-8').decode(bytes);
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole;
    const point = code[1]!.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  });
}

/** Elements whose content is not shown as text. */
const UNSHOWN = new Set(['script', 'style', 'noscript', 'template', 'svg']);
/** Elements that start a new line. */
const BLOCKS = new Set(['p', 'div', 'br', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'section', 'article', 'header', 'footer', 'blockquote', 'pre', 'td', 'th', 'dt', 'dd']);
const DATE_NAMES = new Set(['article:published_time', 'datepublished', 'date', 'pubdate']);
/** A tag longer than this is not a date tag. */
const META_CHARS = 2_000;

const attribute = (tag: string, name: string): string | null => {
  const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return found ? decodeEntities(found[1] ?? found[2] ?? '') : null;
};

/** The title, a publication date when the page gives one, and the visible text in reading order. */
export function htmlToPage(html: string): PageRead {
  const lower = html.toLowerCase();
  const out: string[] = [];
  let title: string | null = null;
  let date: string | null = null;
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open < 0) {
      out.push(html.slice(at));
      break;
    }
    out.push(html.slice(at, open));
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9]*)/i.exec(html.slice(open, open + 40))?.[1]?.toLowerCase();
    if (!name && html[open + 1] !== '!' && html[open + 1] !== '?') {
      // "<" in running text, such as "a < b".
      out.push('<');
      at = open + 1;
      continue;
    }
    const close = html.indexOf('>', open);
    if (close < 0) break;
    at = close + 1;
    if (!name) continue;
    if (html[open + 1] !== '/' && (UNSHOWN.has(name) || name === 'title')) {
      const end = lower.indexOf(`</${name}`, at);
      if (end < 0) break;
      if (name === 'title') title ??= decodeEntities(html.slice(at, end)).replace(/\s+/g, ' ').trim() || null;
      at = end;
      continue;
    }
    if (name === 'meta' && !date && close - open < META_CHARS) {
      const tag = html.slice(open, close);
      const kind = attribute(tag, 'property') ?? attribute(tag, 'name') ?? attribute(tag, 'itemprop');
      if (kind && DATE_NAMES.has(kind.toLowerCase())) date = isoDay(attribute(tag, 'content'));
    }
    out.push(BLOCKS.has(name) ? '\n' : ' ');
  }
  const text = decodeEntities(out.join('')).split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  return { title, text, date };
}
