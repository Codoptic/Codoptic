/**
 * Answers the requests for a shared link. The gateway calls this for every address under /d/ before any session code, and it
 * never passes a request on to Codoptic. It reads only the link's own folder: the file names come from the snapshot, never from
 * the address. Every refusal is the same answer, so a guessed id, a wrong key, an ended or expired link look alike.
 */
import { randomBytes } from 'node:crypto';
import type http from 'node:http';
import { pageCsp, pageHtml } from './page';
import { checkComment, COMMENTS_PER_MINUTE_ADDRESS, COMMENTS_PER_MINUTE_LINK, type Comment } from './comments';
import { appendComment, LINK_ID, openLink, readComments, readSnapshotFile, recordView } from './store';
import { SHARE_CONNECTIONS_MAX, SHARE_REQUESTS_PER_MINUTE, Slots, Window } from './limits';
import type { ShareSnapshot } from './snapshot';

const slots = new Slots(SHARE_CONNECTIONS_MAX);
const perAddress = new Window();
const perLink = new Window();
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

async function readLimited(req: http.IncomingMessage, limit: number): Promise<string | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > limit) return null;
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

function keyOf(req: http.IncomingMessage): string {
  const value = req.headers[KEY_HEADER];
  return typeof value === 'string' ? value : '';
}

function addressOf(req: http.IncomingMessage): string {
  return String(req.headers['cf-connecting-ip'] ?? 'unknown');
}

/** Handles one request under /d/. Returns nothing; every path answers the response itself. */
export async function serveShare(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, method: string, now = Date.now()): Promise<void> {
  if (!slots.enter()) return json(res, 503, { error: { code: 'busy', message: 'Shared links are busy. Try again in a moment.' } }, { 'retry-after': '10', ...corsFor(req) });
  res.once('close', () => slots.leave());
  const address = addressOf(req);
  if (!perAddress.take(`share:${address}`, SHARE_REQUESTS_PER_MINUTE, now)) {
    return json(res, 429, { error: { code: 'slow_down', message: 'Too many requests. Wait a minute.' } }, { 'retry-after': '60', ...corsFor(req) });
  }

  // Preflight from the visitor page: answered for any address, with no link looked up.
  if (method === 'OPTIONS') {
    res.writeHead(204, { ...FIXED_HEADERS, ...corsFor(req), 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': `content-type, ${KEY_HEADER}`, 'access-control-max-age': '600' });
    return void res.end();
  }

  if (perAddress.size() > 10_000) perAddress.prune(now);
  if (perLink.size() > 10_000) perLink.prune(now);

  const parts = pathname.split('/');
  const id = parts[2] ?? '';
  const rest = parts.slice(3).join('/');
  // The page is the same for every id, so a guessed id sees exactly what a real one does. It asks for its copy with the key.
  if (parts[1] === 'd' && parts.length === 3 && (method === 'GET' || method === 'HEAD')) {
    res.writeHead(200, { ...FIXED_HEADERS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': pageCsp() });
    return void res.end(method === 'HEAD' ? undefined : pageHtml());
  }
  // /d/<id>/data and /d/<id>/comments are the only other shapes. Anything else is the same not-here answer.
  if (parts[1] !== 'd' || parts.length < 4 || parts.length > 4 || !LINK_ID.test(id)) return notHere(req, res);

  const key = keyOf(req);
  const link = openLink(id, key, now);
  if (!link) return notHere(req, res);
  const cors = corsFor(req);

  if (rest === 'data' && method === 'GET') {
    recordView(id, now);
    const text = readSnapshotFile(link.snapshotFile);
    res.writeHead(200, { ...FIXED_HEADERS, ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return void res.end(text);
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
    if (body === null) return json(res, 413, { error: { code: 'too_large', message: 'That comment is too large.' } }, cors);
    let input: unknown;
    try {
      input = JSON.parse(body);
    } catch {
      return json(res, 400, { error: { code: 'bad_request', message: 'That comment could not be read.' } }, cors);
    }
    const boards = (JSON.parse(readSnapshotFile(link.snapshotFile)) as ShareSnapshot).boards.map((board) => board.id);
    const checked = checkComment(input, boards);
    if (!checked.ok) return json(res, 400, { error: { code: 'bad_comment', message: checked.message } }, cors);
    // A retry of the same comment (same reference) is answered as stored, and stored once.
    if (checked.ref && readComments(id).some((c) => c.ref === checked.ref)) return json(res, 200, { ok: true, duplicate: true }, cors);
    // The oldest comment makes way once the cap is reached (appendComment keeps the last COMMENT_MAX_COMMENTS).
    const comment: Comment = { id: randomBytes(8).toString('hex'), board: checked.board, text: checked.text, name: checked.name, at: now, ref: checked.ref };
    appendComment(id, comment);
    return json(res, 200, { ok: true }, cors);
  }

  return notHere(req, res);
}
