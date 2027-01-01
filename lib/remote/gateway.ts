import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { notifyMac } from '@/lib/alerts/channels';
import { getApiToken, API_TOKEN_COOKIE } from '@/lib/security/apiToken';
import { APPROVAL_COOKIE, getApprovalNonce } from '@/lib/security/approvalAuthority';
import { AccessError, endSession, finishPairing, finishSignIn, pairingOptions, readSession, signInOptions, SESSION_MAX_MS, takeAttempt, takeConfirmed, type Site } from './access';
import { CONFIRMED_HEADER, GATE_HEADER, gateValue, PHONE_HEADER } from './gate';
import { LOCK_CSS, LOCK_JS, lockPage, MANIFEST, SERVICE_WORKER } from './lockPage';
import { serveShare } from '@/lib/share/serve';

/**
 * The only thing the tunnel can reach. It listens on this Mac's loopback, lets in a paired phone with a live session, and
 * passes on only the addresses listed here: the phone page, its scripts and styles, and app/api/phone. Everything else in
 * Codoptic (the terminal, files, keys, settings) has no address from outside. It is refused by not being on the list, so
 * a route added later is closed until someone opens it.
 */

const COOKIE = '__Host-codoptic_phone';
const AUTH_BODY = 64 * 1024;
const API_BODY = 256 * 1024;
/** A message with up to five pictures, or one recording, as base64 inside JSON. Only an unlocked phone gets this far. */
const MEDIA_BODY = 15 * 1024 * 1024;
const MEDIA = /^\/api\/phone\/(transcribe|tic\/attachment)$/;
/** A message may carry five pictures and five files of up to 10 MB each, as base64 inside JSON. Only start and act take this. */
const MESSAGE_BODY = 90 * 1024 * 1024;
/** A file edited on the phone, sent whole. */
const FILE_BODY = 3 * 1024 * 1024;
const FILES = /^\/api\/phone\/projects\/[a-f0-9]{16}\/files$/;
const MESSAGE = /^\/api\/phone\/(act|start)$/;
/** A picture a Code Space run saved: by run and picture id only; the Mac finds the file from the run's own record. */
const PHONE_PICTURE = /^\/api\/phone\/code-space\/pictures\/[A-Za-z0-9_-]{4,80}\/[A-Za-z0-9_-]{4,80}$/;

const APP_GET = [
  PHONE_PICTURE,
  /** A Tic or Code Space picture job's line and its picture, by job id only. */
  /^\/api\/phone\/pictures\/jobs\/[A-Za-z0-9_-]{6,80}(\/picture\/[1-9][0-9]{0,2})?$/,
  /^\/_next\/static\/[\w./@()[\]~%-]+$/,
  /^\/api\/phone\/(home|stream|projects|push|schedules|diagrams|recap|attachment|branches|folders|commands|agents|hooks|helpers|sandbox|review-eval)$/,
  // Tic: its conversation, what waits for a yes, tasks and routines.
  /^\/api\/phone\/tic$/,
  // Tic's files (pictures and documents in Tic's own folder), read only. Opening one on the Mac is not offered here.
  /^\/api\/phone\/tic\/files$/,
  // The usage numbers and the budgets, read only.
  /^\/api\/phone\/analytics\/(usage|budgets|sources)$/,
  /^\/api\/phone\/runs\/[^/]{1,200}(\/changes|\/screen|\/earlier|\/export|\/plan|\/copy)?$/,
  // What helpers and commands are at work in a run. Read only.
  /^\/api\/phone\/runs\/[^/]{1,200}\/tasks$/,
  // The loop journal of a run's conversation, and the research reports on this Mac. Read only.
  /^\/api\/phone\/runs\/[^/]{1,200}\/journal$/,
  /^\/api\/phone\/research$/,
  /^\/api\/phone\/research\/[^/]{1,200}$/,
  // One file the run made or changed. Its path travels in the query, where an encoded slash is allowed.
  /^\/api\/phone\/runs\/[^/]{1,200}\/file$/,
  // A picture the run took, such as the Simulator. The artifact id travels in the query.
  /^\/api\/phone\/runs\/[^/]{1,200}\/shot$/,
  // A project on this Mac, by its id: its files, its git state and its pull request. Paths travel in the query.
  /^\/api\/phone\/projects\/[a-f0-9]{16}\/(files|find|git|diff|pull|conflicts|queue)$/,
  /^\/api\/phone\/terminal(\/[a-f0-9-]{36}\/stream)?$/,
  /^\/api\/phone\/settings\/(models|keys|alerts|schedules|tools)$/,
  // The Plugins list, read only: the phone can see what is connected, never change it.
  /^\/api\/phone\/plugins$/,
  // Code reviews of a phone project. Read only.
  /^\/api\/phone\/reviews(\/[^/]{1,200})?$/,
  // What waits for the person: runs, goals, Tic and research. Read only.
  /^\/api\/phone\/needs$/,
];
// seen: a visible page says it is in use. Any POST from the phone counts as use, so this one only has to be sent.
const APP_POST = [/^\/api\/phone\/pictures\/jobs\/[A-Za-z0-9_-]{6,80}\/(stop|again|approve)$/, /^\/api\/phone\/(act|start|push|transcribe|seen|folders|tic|tic\/attachment)$/, /^\/api\/phone\/analytics\/budgets$/, /^\/api\/phone\/runs\/[^/]{1,200}\/screen$/,
  /^\/api\/phone\/projects\/[a-f0-9]{16}\/(files|git|conflicts|queue)$/,
  /^\/api\/phone\/terminal(\/[a-f0-9-]{36}\/(input|resize|close))?$/,
  // Carry on a stopped report, or ask a follow-up to a finished one. Either reaches the web, so the Mac approves it as it does a start.
  /^\/api\/phone\/research\/[^/]{1,200}\/(resume|followup)$/,
  // Approve or resume a saved workflow run from Needs you. The run is named by id; the approved command is read from its record.
  /^\/api\/phone\/workflow-runs\/resume$/,
  /^\/api\/phone\/settings\/(models|keys|alerts|schedules|tools)$/,
  // Tests a saved key with the Mac's check. It sends one short request and changes nothing.
  /^\/api\/phone\/settings\/keys\/check$/,
  // The Mac's health checks, run on request. They send one short request to each model provider and change nothing.
  /^\/api\/phone\/health$/,
  // A side question, a folder added to the conversation, and a code review. None of them names a folder on the Mac.
  /^\/api\/phone\/runs\/[^/]{1,200}\/(side|dirs)$/,
  /^\/api\/phone\/reviews(\/[^/]{1,200})?$/,
  // A security audit of a phone project. It names the project, never a folder.
  /^\/api\/phone\/audits$/,
  /^\/api\/phone\/helpers$/,
  // Waves away one finished item of Needs you. Nothing is answered or sent.
  /^\/api\/phone\/needs\/dismiss$/,
  // Answers one waiting request in place: an approval once or a decline, a question's pick or typed answer, or a delivery's yes or fix. Each is checked on the Mac.
  /^\/api\/phone\/needs\/(answer|delivery)$/,
];
/** The phone app is one page, which reads what to show from the query. */
const PAGE = '/phone';

export interface GatewayOptions {
  site: () => Site | null;
  /** Where Codoptic itself listens. */
  app: () => string | null;
}

const sha = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const BASE_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(self), geolocation=(), payment=()',
  'x-robots-tag': 'noindex, nofollow',
};
// frame-src blob: lets the page show a PDF it has fetched; nothing else is framed.
const csp = (scripts: string) =>
  `default-src 'none'; script-src ${scripts}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

/** Whether a GET path is one the phone may reach through the gateway (paired sessions only; the gateway checks that first). */
export function phoneGetAllowed(pathname: string): boolean {
  return APP_GET.some((rule) => rule.test(pathname));
}

/** Whether a POST path is one the phone may reach through the gateway (paired sessions only). */
export function phonePostAllowed(pathname: string): boolean {
  return APP_POST.some((rule) => rule.test(pathname));
}

export function createGateway(options: GatewayOptions): http.Server {
  const server = http.createServer((req, res) => {
    void handle(req, res, options).catch((error: unknown) => {
      if (res.headersSent) return void res.destroy();
      if (error instanceof AccessError) return send(res, error.status, { error: { code: error.code, message: error.message } });
      console.error('[phone]', error instanceof Error ? error.message : error);
      send(res, 502, { error: { code: 'not_available', message: 'Codoptic did not answer. Try again in a moment.' } });
    });
  });
  // A body that trickles in must not hold a connection for long. A live stream is a response, so these do not end it.
  // Each reader below has its own, shorter limit; this one leaves room for pictures over a slow line.
  server.requestTimeout = 130_000;
  server.headersTimeout = 15_000;
  server.maxConnections = 200;
  return server;
}

function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { ...BASE_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

function asset(res: http.ServerResponse, type: string, body: string | Buffer, headers: Record<string, string> = {}): void {
  res.writeHead(200, { ...BASE_HEADERS, 'content-type': type, 'cache-control': 'no-cache', ...headers });
  res.end(body);
}

const cookieOf = (req: http.IncomingMessage) => (req.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
const setCookie = (token: string) => ({ 'set-cookie': `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${token ? Math.floor(SESSION_MAX_MS / 1000) : 0}` });

async function readBody(req: http.IncomingMessage, limit: number, withinMs: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  const late = setTimeout(() => req.destroy(), withinMs);
  req.once('close', () => clearTimeout(late));
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > limit) throw new AccessError(413, 'too_large', 'That is too much to send at once.');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const fromNodeModules = (file: string) => readFileSync(path.join(process.cwd(), 'node_modules', file));

async function handle(req: http.IncomingMessage, res: http.ServerResponse, options: GatewayOptions): Promise<void> {
  const site = options.site();
  const method = req.method ?? 'GET';
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://gateway');
  } catch {
    return send(res, 400, { error: { code: 'bad_request', message: 'That address is not valid.' } });
  }
  // A browser's check before a shared link's request. It carries no data and no address header, so only the share code answers it.
  if (method === 'OPTIONS' && (url.pathname === '/d' || url.pathname.startsWith('/d/'))) return serveShare(req, res, url.pathname, method);
  // The Worker says which address was asked for. Anything but the one we set up is somebody else's page in front of it.
  if (!site || req.headers['x-forwarded-host'] !== site.host) return send(res, 421, { error: { code: 'wrong_address', message: 'This address does not lead to Codoptic.' } });
  const { pathname } = url;
  // An encoded slash, dot or backslash means one thing here and another to whoever decodes it next. No address of ours has one.
  if (/^[^?]*(%(2e|2f|5c|25|00)|\\|\/\/)/i.test(req.url ?? '')) return send(res, 404, { error: { code: 'not_here', message: 'That is not available on the phone.' } });
  // Shared links are answered here, from their own folder, before any session or Codoptic code. They never reach the app.
  if (pathname === '/d' || pathname.startsWith('/d/')) return serveShare(req, res, pathname, method);

  if (method === 'GET' || method === 'HEAD') {
    if (pathname === '/manifest.webmanifest') return asset(res, 'application/manifest+json', MANIFEST);
    if (pathname === '/sw.js') return asset(res, 'text/javascript; charset=utf-8', SERVICE_WORKER);
    if (pathname === '/icon.png' || pathname === '/favicon.ico' || pathname === '/apple-touch-icon.png') return asset(res, 'image/png', readFileSync(path.join(process.cwd(), 'public', 'logo.png')), { 'cache-control': 'public, max-age=86400' });
    if (pathname === '/auth/lock.js') return asset(res, 'text/javascript; charset=utf-8', LOCK_JS);
    if (pathname === '/auth/lock.css') return asset(res, 'text/css; charset=utf-8', LOCK_CSS);
    if (pathname === '/auth/passkey.js') return asset(res, 'text/javascript; charset=utf-8', fromNodeModules('@simplewebauthn/browser/dist/bundle/index.umd.min.js'));
    if (pathname === '/robots.txt') return asset(res, 'text/plain', 'User-agent: *\nDisallow: /\n');
  } else {
    // Another site can make a browser send a form here. It cannot send our Origin.
    if (method !== 'POST') return send(res, 405, { error: { code: 'not_allowed', message: 'That is not possible from the phone.' } }, { allow: 'GET, POST' });
    if (req.headers.origin !== site.origin) return send(res, 403, { error: { code: 'wrong_origin', message: 'That did not come from the Codoptic page.' } });
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return send(res, 415, { error: { code: 'json_only', message: 'Only JSON is accepted.' } });
  }

  const token = cookieOf(req);
  if (pathname.startsWith('/auth/')) return auth(req, res, site, method, pathname, token);

  const session = readSession(token, method === 'POST');
  const isPage = method === 'GET' && pathname === PAGE;
  if (!session) {
    if (isPage || (method === 'GET' && (pathname === '/' || pathname === '/pair'))) {
      res.writeHead(200, { ...BASE_HEADERS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': csp("'self'") });
      return void res.end(lockPage(pathname === '/pair'));
    }
    return send(res, 401, { error: { code: 'locked', message: 'Unlock Codoptic to go on.' } });
  }
  if (method === 'GET' && (pathname === '/' || pathname === '/pair')) return void res.writeHead(303, { ...BASE_HEADERS, location: `${PAGE}${url.search}` }).end();

  const allowed = isPage || (method === 'GET' ? APP_GET : method === 'POST' ? APP_POST : []).some((rule) => rule.test(pathname));
  if (!allowed) return send(res, 404, { error: { code: 'not_here', message: 'That is not available on the phone.' } });
  if (!takeAttempt(`use:${session.phoneId}`, 600)) return send(res, 429, { error: { code: 'slow_down', message: 'Too many requests. Wait a minute.' } }, { 'retry-after': '60' });

  const base = options.app();
  if (!base) return send(res, 503, { error: { code: 'starting', message: 'Codoptic is still starting. Try again in a moment.' } });
  const body = method === 'POST' ? await readRequest(req, pathname) : undefined;
  await pass(req, res, { base, token, path: `${pathname}${url.search}`, method, body, page: isPage, headers: {
    [GATE_HEADER]: gateValue(),
    [PHONE_HEADER]: session.phoneId,
    ...confirmedFor(pathname, body, token),
  } });
}

function readRequest(req: http.IncomingMessage, pathname: string): Promise<Buffer> {
  if (MESSAGE.test(pathname)) return readBody(req, MESSAGE_BODY, 120_000);
  if (FILES.test(pathname)) return readBody(req, FILE_BODY, 60_000);
  return MEDIA.test(pathname) ? readBody(req, MEDIA_BODY, 120_000) : readBody(req, API_BODY, 30_000);
}

const CONFIRMABLE = new Set(['/api/phone/act', '/api/phone/tic', '/api/phone/settings/keys', '/api/phone/settings/alerts', '/api/phone/analytics/budgets']);

/** A passkey confirmation counts for the one request it was made for, once. */
function confirmedFor(pathname: string, body: Buffer | undefined, token: string): Record<string, string> {
  if (!CONFIRMABLE.has(pathname) || !body) return {};
  try {
    const request: unknown = JSON.parse(body.toString('utf8')).toolCallId;
    return typeof request === 'string' && takeConfirmed(token, request) ? { [CONFIRMED_HEADER]: encodeURIComponent(request) } : {};
  } catch {
    return {};
  }
}

const signingIn = new Map<string, number>();

async function auth(req: http.IncomingMessage, res: http.ServerResponse, site: Site, method: string, pathname: string, token: string): Promise<void> {
  if (method === 'GET') {
    if (pathname === '/auth/me') return send(res, 200, { unlocked: Boolean(readSession(token)) });
    return send(res, 404, { error: { code: 'not_here', message: 'That is not available on the phone.' } });
  }
  const from = String(req.headers['cf-connecting-ip'] ?? 'unknown');
  // A code or passkey cannot be guessed at any rate, so the shared limit only spares this Mac. Low, it would let a stranger keep the owner out.
  if (!takeAttempt(`auth:${from}`, 20) || !takeAttempt('auth:everyone', 600)) return send(res, 429, { error: { code: 'slow_down', message: 'Too many tries. Wait a minute, then try again.' } }, { 'retry-after': '60' });
  // Nobody signs in over a dozen connections. Held open and slow, they would keep others out.
  if ((signingIn.get(from) ?? 0) >= 4) return send(res, 429, { error: { code: 'slow_down', message: 'Too many tries at once. Wait a moment.' } }, { 'retry-after': '10' });
  signingIn.set(from, (signingIn.get(from) ?? 0) + 1);
  res.once('close', () => {
    const left = (signingIn.get(from) ?? 1) - 1;
    if (left > 0) signingIn.set(from, left);
    else signingIn.delete(from);
  });
  const input = parse(await readBody(req, AUTH_BODY, 10_000));
  const text = (key: string, most = 200) => (typeof input[key] === 'string' ? (input[key] as string).slice(0, most) : '');
  const response = (input.response && typeof input.response === 'object' ? input.response : {}) as never;
  switch (pathname) {
    case '/auth/pair/options': return send(res, 200, await pairingOptions(site, text('code')));
    case '/auth/pair/verify': {
      const { token: opened, phone } = await finishPairing(site, { code: text('code'), challengeId: text('challengeId'), name: text('name'), response });
      // Said on the Mac too: a phone nobody meant to pair must not go unnoticed.
      void notifyMac('A phone was paired with Codoptic', `${phone.name} can now follow and steer your work. Not you? Remove it in Settings, Phone.`).catch(() => undefined);
      return send(res, 200, { ok: true }, setCookie(opened));
    }
    case '/auth/options': return send(res, 200, await signInOptions(site));
    case '/auth/verify': {
      const { token: opened } = await finishSignIn(site, { challengeId: text('challengeId'), response });
      return send(res, 200, { ok: true }, setCookie(opened));
    }
    case '/auth/confirm/options': return send(res, 200, await signInOptions(site, { token, request: text('request') }));
    case '/auth/confirm/verify': {
      await finishSignIn(site, { challengeId: text('challengeId'), response, confirming: { token, request: text('request') } });
      return send(res, 200, { ok: true });
    }
    case '/auth/lock':
      endSession(token);
      return send(res, 200, { ok: true }, setCookie(''));
    default: return send(res, 404, { error: { code: 'not_here', message: 'That is not available on the phone.' } });
  }
}

function parse(body: Buffer): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(body.toString('utf8') || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* said below */ }
  throw new AccessError(400, 'bad_request', 'That could not be read.');
}

/** Hands one request to Codoptic and its answer back. Only named headers cross, in either direction. */
async function pass(req: http.IncomingMessage, res: http.ServerResponse, to: { base: string; token: string; path: string; method: string; body?: Buffer; page: boolean; headers: Record<string, string> }): Promise<void> {
  const gone = new AbortController();
  res.on('close', () => gone.abort());
  const lastEvent = req.headers['last-event-id'];
  const answer = await fetch(`${to.base}${to.path}`, {
    method: to.method,
    body: to.body ? new Uint8Array(to.body) : undefined,
    redirect: 'manual',
    signal: gone.signal,
    headers: {
      ...to.headers,
      // Codoptic's own guard still applies: this is a request from this Mac, by its own page.
      cookie: `${API_TOKEN_COOKIE}=${getApiToken()}; ${APPROVAL_COOKIE}=${getApprovalNonce()}`,
      'sec-fetch-site': 'same-origin',
      accept: to.page ? 'text/html' : String(req.headers.accept ?? '*/*'),
      'accept-encoding': 'identity',
      ...(to.body ? { 'content-type': 'application/json', origin: to.base } : {}),
      ...(typeof lastEvent === 'string' ? { 'last-event-id': lastEvent } : {}),
    },
  });
  const type = answer.headers.get('content-type') ?? 'application/octet-stream';
  // Codoptic's page hands its own token and approval cookies to a browser. They must never leave the Mac, so no cookie is passed on.
  const headers: Record<string, string> = { ...BASE_HEADERS, 'content-type': type, 'cache-control': to.path.startsWith('/_next/static/') && answer.ok ? 'private, max-age=31536000, immutable' : 'no-store' };
  // Set only by a file download, which says whether it is a download or a picture to show.
  const disposition = answer.headers.get('content-disposition');
  if (disposition) headers['content-disposition'] = disposition;
  // A file download carries its own sandbox policy from Codoptic; it is passed on so the phone enforces it too.
  const policy = answer.headers.get('content-security-policy');
  if (policy && !to.page) headers['content-security-policy'] = policy;
  if (to.page) {
    const html = await answer.text();
    const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((match) => sha(match[1]!));
    res.writeHead(answer.status, { ...headers, 'content-security-policy': csp(["'self'", ...new Set(inline)].join(' ')) });
    return void res.end(html);
  }
  if (type.startsWith('text/event-stream')) headers['x-accel-buffering'] = 'no';
  res.writeHead(answer.status, headers);
  if (!answer.body) return void res.end();
  res.flushHeaders();
  if (type.startsWith('text/event-stream')) {
    // The stream ends with the session: a phone removed on the Mac stops hearing at once. It does not count as use: a hidden
    // phone can keep a stream open, so the page counts itself as in use with POST /api/phone/seen while it is visible.
    const watch = setInterval(() => void (readSession(to.token) || res.destroy()), 2_000);
    res.on('close', () => clearInterval(watch));
  }
  const body = Readable.fromWeb(answer.body as import('node:stream/web').ReadableStream);
  body.on('error', () => res.destroy());
  body.pipe(res);
}
