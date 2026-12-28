import { MAX_PASSAGE_BYTES, MAX_SOURCE_CHARS } from './store';
import { describeError, isAbort } from './text';
import type { ResearchSource } from './types';
import { webAddress } from '@/lib/security/webAddress';

export interface SearchHit {
  url: string;
  title: string;
  date: string | null;
  snippet: string;
}

export interface PageRead {
  title: string | null;
  text: string;
  date: string | null;
}

/** A page title can hold line breaks and tabs, which broke the source list. */
const oneLine = (title: string): string => title.replace(/\s+/g, ' ').trim();

/** A short page whose whole text is a wall, not the article. A long article that mentions JavaScript is still read. */
const BLOCK_PAGE_CHARS = 1_200;
const BLOCK_PAGE = /please enable javascript|enable javascript and cookies|cookies to continue|access denied|checking your browser|verify you are (?:a )?human|attention required/i;

function blockPageReason(text: string): string | null {
  const words = text.replace(/\s+/g, ' ').trim();
  if (words.length > BLOCK_PAGE_CHARS || !BLOCK_PAGE.test(words)) return null;
  return 'The page is a block page, so it was not read.';
}

/**
 * The sources of one report, shared by every lane. A page is fetched once: a second lane that finds the same address
 * gets the stored source, and a follow-up starts with the sources of the report it continues.
 */
export class SourceBook {
  private readonly byKey = new Map<string, ResearchSource>();
  private readonly inflight = new Map<string, Promise<ResearchSource>>();

  constructor(readonly sources: ResearchSource[]) {
    for (const source of sources) this.byKey.set(keyOf(source), source);
  }

  /** Bytes of page text already stored across the report. */
  storedBytes(): number {
    return this.sources.reduce((sum, s) => sum + Buffer.byteLength(s.passages, 'utf8'), 0);
  }

  /** The source for a search hit, adding it if it is new. A hit that is not a web link is not a source. */
  register(hit: SearchHit, lane: string): ResearchSource | null {
    const address = webAddress(hit.url);
    if (!address) return null;
    const key = canonicalUrl(address);
    const existing = this.byKey.get(key);
    if (existing) {
      if (!existing.lanes.includes(lane)) existing.lanes.push(lane);
      return existing;
    }
    const source: ResearchSource = {
      n: this.sources.length + 1,
      kind: 'web',
      title: oneLine(hit.title) || hit.url,
      address: key,
      date: hit.date,
      status: 'not_read',
      passages: '',
      snippet: hit.snippet.slice(0, 400),
      lanes: [lane],
    };
    this.sources.push(source);
    this.byKey.set(key, source);
    return source;
  }

  /** A local document, already read. */
  addLocal(doc: { address: string; title: string; date: string | null; text: string }): ResearchSource {
    const existing = this.byKey.get(`local:${doc.address}`);
    if (existing) return existing;
    const source: ResearchSource = { n: this.sources.length + 1, kind: 'local', title: oneLine(doc.title), address: doc.address, date: doc.date, status: 'not_read', passages: '', lanes: [] };
    this.sources.push(source);
    this.byKey.set(`local:${doc.address}`, source);
    this.store(source, doc.text);
    return source;
  }

  /** Reads a web source. A page already read is left as it is. A page that failed earlier is tried again. Failure is kept on the source, and no lane is failed by it. */
  async ensureRead(source: ResearchSource, read: (url: string, signal?: AbortSignal) => Promise<PageRead>, lane: string, signal?: AbortSignal): Promise<ResearchSource> {
    if (source.status === 'read') return source;
    if (!source.lanes.includes(lane)) source.lanes.push(lane);
    const key = keyOf(source);
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const job = (async () => {
      try {
        const page = await read(source.address, signal);
        const blocked = blockPageReason(page.text);
        if (!page.text.trim()) {
          source.status = 'unreadable';
          source.error = 'The page had no text.';
        } else if (blocked) {
          source.status = 'unreadable';
          source.error = blocked;
        } else {
          source.date = source.date ?? page.date;
          if (page.title && source.title === source.address) source.title = oneLine(page.title);
          this.store(source, page.text);
        }
      } catch (err) {
        if (isAbort(err)) throw err;
        source.status = 'unreadable';
        source.error = describeError(err);
      } finally {
        this.inflight.delete(key);
      }
      return source;
    })();
    this.inflight.set(key, job);
    return job;
  }

  /**
   * Pages that were read come first, numbered from 1, so the report's citations are small numbers without gaps. A follow-up
   * starts from the same order, so an earlier report's numbers keep their meaning.
   */
  renumber(findings: Array<{ source: number }>): void {
    const ordered = [...this.sources.filter((s) => s.status === 'read'), ...this.sources.filter((s) => s.status !== 'read')];
    const next = new Map(ordered.map((source, i) => [source.n, i + 1]));
    for (const finding of findings) finding.source = next.get(finding.source) ?? finding.source;
    for (const source of ordered) source.n = next.get(source.n)!;
    this.sources.splice(0, this.sources.length, ...ordered);
  }

  private store(source: ResearchSource, text: string): void {
    const room = MAX_PASSAGE_BYTES - this.storedBytes();
    if (room <= 0) {
      source.status = 'unreadable';
      source.error = 'Not stored: the report reached its text limit.';
      return;
    }
    const kept = fitBytes(text.slice(0, MAX_SOURCE_CHARS), room);
    source.passages = kept;
    source.truncated = kept.length < text.length;
    source.status = 'read';
  }
}

/** The start of the text that fits in the given number of UTF-8 bytes, without a broken character at the end. */
function fitBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  return Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8').replace(/\uFFFD$/, '');
}

/** Address without its fragment and tracking parameters, so one page has one key. */
export function canonicalUrl(raw: string): string {
  try {
    // %2D and - are the same address: only letters, digits and - . _ ~ are ever decoded.
    const url = new URL(raw.trim().replace(/%(2D|2E|5F|7E|3\d|[46][1-9A-F]|[57][0-9A])/gi, (code) => decodeURIComponent(code)));
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (/^(utm_.*|ref|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    url.hostname = url.hostname.toLowerCase();
    return url.toString().replace(/\/(\?|$)/, '$1');
  } catch {
    return raw.trim();
  }
}

function keyOf(source: ResearchSource): string {
  return source.kind === 'local' ? `local:${source.address}` : canonicalUrl(source.address);
}
