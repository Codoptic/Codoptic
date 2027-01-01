/**
 * Answers the requests for a shared link. The gateway calls this for every address under /d/ before any session code, and it
 * never passes a request on to Codoptic. It reads only the link's own folder: the file names come from the record, never from
 * the address. Every refusal is the same answer, so a guessed id, a wrong key, an ended or expired link look alike.
 *
 * Limits, so a visitor cannot stop the Mac: at most 60 open requests in all, with no cap per address (an office shares one); once 80% are
 * taken, a newcomer cuts the reader that has taken least in the last 2 s, whatever its address; the copy is streamed from disk
 * with backpressure and a reader that takes nothing for 10 s is cut; a link may send 1 GB of copy a minute, and one address a quarter
 * of that, counted as the bytes are read for sending; a comment body has 10 s to arrive.
 */
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type http from 'node:http';
import { pageCsp, pageHtml } from './page';
import { visitorAddress, visitorProofSecret } from './visitor';
import { checkComment, COMMENTS_PER_MINUTE_ADDRESS, COMMENTS_PER_MINUTE_LINK, type Comment } from './comments';
import { storeComment, hasCommentRef, LINK_ID, openLink, readComments, recordView, trackReader } from './store';
import { ByteBudget, Readers, SHARE_CONNECTIONS_MAX, SHARE_CROWDED_AT, SHARE_REQUESTS_PER_MINUTE, Slots, Window } from './limits';

/** A reader that takes nothing for this long is cut, so stalled readers cannot hold the link's slots for long. */
export const IDLE_CUT_MS = 10_000;
export const BODY_WITHIN_MS = 10_000;
/** Copy a link may send in one minute, over all its readers: a 10 MB design, opened by 15 people with two reloads each, is 300 MB. */
export const BYTES_PER_MINUTE = 1024 * 1024 * 1024;
/** One address may use at most a quarter of a link's minute, so one visitor cannot use up the budget for everyone. */
export const BYTES_PER_MINUTE_ADDRESS = BYTES_PER_MINUTE / 4;

const slots = new Slots(SHARE_CONNECTIONS_MAX);
const perAddress = new Window();
const perLink = new Window();
/** The copies being read now, for the crowded rule: the one that has taken least in the last 2 s goes first, whatever its address. */
interface ReaderHandle {
  cut: () => void;
}
const readers = new Readers<ReaderHandle>();
const budgetByLink = new Map<string, ByteBudget>();
const COMMENT_BODY = 16 * 1024;
const KEY_HEADER = 'x-share-key';

const NOT_HERE = { error: { code: 'not_found', message: 'This link is not here. It may have ended.' } };

const FIXED_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'cross-origin-resource-policy': 'cross-origin',
};

function json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { ...FIXED_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

/** The visitor page runs with an opaque origin, so its requests carry Origin: null. Only that origin is answered, with no credentials. */
function corsFor(req: http.IncomingMessage): Record<string, string> {
  const origin = req.headers.origin;
  return origin === 'null' ? { 'access-control-allow-origin': 'null', vary: 'Origin' } : { vary: 'Origin' };
}

function notHere(req: http.IncomingMessage, res: http.ServerResponse): void {
  json(res, 404, NOT_HERE, corsFor(req));
}

/** Reads a small body; a body over the limit is refused (null), and one that takes longer than 10 s is 'late'. */
async function readLimited(req: http.IncomingMessage, limit: number): Promise<string | null | 'late'> {
  const parts: Buffer[] = [];
  let size = 0;
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    req.destroy();
  }, BODY_WITHIN_MS);
  try {
    for await (const part of req as AsyncIterable<Buffer>) {
      size += part.length;
      if (size > limit) return null;
      parts.push(part);
    }
  } catch {
    return late ? 'late' : null;
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(parts).toString('utf8');
}

function keyOf(req: http.IncomingMessage): string {
  const value = req.headers[KEY_HEADER];
  return typeof value === 'string' ? value : '';
}

function addressOf(req: http.IncomingMessage): string {
  return visitorAddress(req, visitorProofSecret());
}

/** The copy budget of one link: bytes actually sent in the last minute, over all its readers. */
function budgetOf(id: string): ByteBudget {
  const known = budgetByLink.get(id);
  if (known) return known;
  const fresh = new ByteBudget(BYTES_PER_MINUTE, BYTES_PER_MINUTE_ADDRESS);
  budgetByLink.set(id, fresh);
  return fresh;
}

/** Handles one request under /d/. Every path answers the response itself. */
export async function serveShare(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, method: string, now = Date.now()): Promise<void> {
  // Once 80% of the places are taken, a newcomer makes room: the reader that has taken least in the last 2 s is cut, whatever
  // its address. There is no fixed cap per address, so an office at one address is not refused.
  if (slots.count >= SHARE_CROWDED_AT) readers.least(Date.now())?.cut();
  if (!slots.enter()) return json(res, 503, { error: { code: 'busy', message: 'Shared links are busy. Try again in a moment.' } }, { 'retry-after': '10', ...corsFor(req) });
  // A place is given back once, whether the request ends, or a reader is cut to make room for another.
  let held = true;
  const release = (): void => {
    if (!held) return;
    held = false;
    slots.leave();
  };
  res.once('close', release);
  const address = addressOf(req);
  if (!perAddress.take(`share:${address}`, SHARE_REQUESTS_PER_MINUTE, now)) {
    return json(res, 429, { error: { code: 'slow_down', message: 'Too many requests. Wait a minute.' } }, { 'retry-after': '60', ...corsFor(req) });
  }
  if (perAddress.size() > 10_000) perAddress.prune(now);
  if (perLink.size() > 10_000) perLink.prune(now);

  // The page is the same for every id, so a guessed id sees exactly what a real one does. It asks for its copy with the key.
  const parts = pathname.split('/');
  const id = parts[2] ?? '';
  const rest = parts.slice(3).join('/');
  if (parts[1] === 'd' && parts.length === 3 && (method === 'GET' || method === 'HEAD')) {
    res.writeHead(200, { ...FIXED_HEADERS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': pageCsp() });
    return void res.end(method === 'HEAD' ? undefined : pageHtml());
  }
  // Preflight from the visitor page: answered after the checks above, with no link looked up.
  if (method === 'OPTIONS') {
    res.writeHead(204, { ...FIXED_HEADERS, ...corsFor(req), 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': `content-type, ${KEY_HEADER}`, 'access-control-max-age': '600' });
    return void res.end();
  }
  // /d/<id>/data and /d/<id>/comments are the only other shapes. Anything else is the same not-here answer.
  if (parts[1] !== 'd' || parts.length !== 4 || !LINK_ID.test(id)) return notHere(req, res);

  const link = openLink(id, keyOf(req), now);
  if (!link) return notHere(req, res);
  const cors = corsFor(req);

  if (rest === 'data' && method === 'GET') {
    // Charged as the copy is sent (below), so a request that is closed at once costs about nothing. Refused only when the
    // budget is already spent for this address or for the link.
    const budget = budgetOf(id);
    if (budget.left(address, now) <= 0) return json(res, 429, { error: { code: 'slow_down', message: 'This link has sent a lot in the last minute. Try again shortly.' } }, { 'retry-after': '60', ...cors });
    recordView(id, now);
    res.writeHead(200, { ...FIXED_HEADERS, ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(link.bytes) });
    // Nothing is read whole: the file goes out as the reader takes it (pipe applies backpressure). A reader that takes nothing
    // for 30 s is cut.
    const file = createReadStream(link.snapshotFile, { highWaterMark: 64 * 1024 });
    let idle: NodeJS.Timeout;
    const reader: ReaderHandle = {
      cut: () => {
        // Gives the place back at once, so the newcomer that cut this reader gets it now.
        release();
        readers.remove(reader);
        file.destroy();
        res.destroy();
      },
    };
    const cut = reader.cut;
    readers.add(reader);
    const arm = (): void => {
      clearTimeout(idle);
      idle = setTimeout(cut, IDLE_CUT_MS);
    };
    arm();
    file.on('data', (chunk: Buffer | string) => {
      arm();
      // The pipe reads from disk only as fast as the visitor takes the copy, so what is read is what was sent.
      const sent = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
      budget.charge(address, sent);
      readers.sent(reader, sent);
      if (budget.left(address) <= 0) cut();
    });
    res.on('drain', arm);
    // Stop closes this reader too (endLink), so a copy already being read gets nothing more.
    const untrack = trackReader(id, cut);
    res.once('close', () => {
      clearTimeout(idle);
      file.destroy();
      readers.remove(reader);
      untrack();
    });
    file.on('error', () => res.destroy());
    return void file.pipe(res);
  }

  if (rest === 'comments' && method === 'GET') {
    const comments = readComments(id).map(({ id: commentId, board, text, name, at }) => ({ id: commentId, board, text, name, at }));
    return json(res, 200, { comments }, cors);
  }

  if (rest === 'comments' && method === 'POST') {
    // A comment is stored only on a link that is open and with the right key, and only after both its limits.
    if (!perAddress.take(`comment:${address}`, COMMENTS_PER_MINUTE_ADDRESS, now) || !perLink.take(`comment:${id}`, COMMENTS_PER_MINUTE_LINK, now)) {
      return json(res, 429, { error: { code: 'slow_down', message: 'Too many comments. Wait a minute, then try again.' } }, { 'retry-after': '60', ...cors });
    }
    const body = await readLimited(req, COMMENT_BODY);
    if (body === 'late') return json(res, 408, { error: { code: 'too_slow', message: 'That took too long to send. Try again.' } }, cors);
    if (body === null) return json(res, 413, { error: { code: 'too_large', message: 'That comment is too large.' } }, cors);
    let input: unknown;
    try {
      input = JSON.parse(body);
    } catch {
      return json(res, 400, { error: { code: 'bad_request', message: 'That comment could not be read.' } }, cors);
    }
    const checked = checkComment(input, link.boardIds);
    if (!checked.ok) return json(res, 400, { error: { code: 'bad_comment', message: checked.message } }, cors);
    // A retry of the same comment (same reference) is answered as stored, and stored once.
    if (checked.ref && hasCommentRef(id, checked.ref)) return json(res, 200, { ok: true, duplicate: true }, cors);
    const comment: Comment = { id: randomBytes(8).toString('hex'), board: checked.board, text: checked.text, name: checked.name, at: now, ref: checked.ref };
    const stored = storeComment(id, comment);
    // Stopped, expired or trashed while the comment was arriving: the same not-here answer, and nothing was written.
    if (stored === 'ended') return notHere(req, res);
    if (stored === 'closed') return json(res, 403, { error: { code: 'comments_closed', message: 'Comments are closed on this link.' } }, cors);
    if (stored === 'full') return json(res, 409, { error: { code: 'full', message: 'This link has as many comments as it can hold. Ask the person who shared it to make room.' } }, cors);
    return json(res, 200, { ok: true }, cors);
  }

  return notHere(req, res);
}
