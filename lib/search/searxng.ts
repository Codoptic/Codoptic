import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SearchResult } from '@/lib/agent/freerouter/client';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { searchFolder } from './store';

/**
 * SearXNG, a self-hosted metasearch engine. Two ways to reach it: a managed container this app runs through Docker,
 * bound to 127.0.0.1 only, or an address the person typed. Either way only GET /search is ever called on it.
 */

export const SEARXNG_IMAGE = 'searxng/searxng@sha256:65fbc80818551d6709ec3e231a4c33fa10fa51102be750fae1cffa0f5d29103b';
export const SEARXNG_CONTAINER = 'codoptic-searxng';
export const SEARXNG_PORT = 8888;
/** Shown before a download, so the person knows what they are agreeing to. */
export const SEARXNG_IMAGE_MB = 101;
const DOCKER_TIMEOUT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface SearxngRequest {
  query: string;
  numResults: number;
  /** YYYY-MM-DD: results published before this day are dropped. */
  startDate?: string;
  language?: string;
  categories?: string[];
  includeDomains?: string[];
  excludeDomains?: string[];
}

export interface SearxngOutcome {
  results: Array<SearchResult & { sources: string[] }>;
  /** Plain sentences for engines that did not answer, and options that could not be honoured. */
  notes: string[];
}

export class SearxngError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'SearxngError';
    this.status = status;
  }
}

/** Checks a typed address: http or https only, no login, no query or fragment. Returns it without a trailing slash. */
export function checkSearxngAddress(raw: string): string {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new SearxngError('Type a full address, starting with http:// or https://.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SearxngError('The address must start with http:// or https://.');
  if (url.username || url.password) throw new SearxngError('Remove the user name and password from the address.');
  if (url.search || url.hash) throw new SearxngError('Type the address of the instance only, without a query or #part.');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export const managedAddress = (port = SEARXNG_PORT) => `http://127.0.0.1:${port}`;

const searchUrl = (base: string) => `${checkSearxngAddress(base)}/search`;

/** SearXNG's time_range has three steps, so the start date is also checked on each result. */
function timeRange(startDate: string | undefined, now = Date.now()): 'day' | 'month' | 'year' | undefined {
  if (!startDate) return undefined;
  const days = (now - Date.parse(startDate)) / 86_400_000;
  if (!Number.isFinite(days)) return undefined;
  if (days <= 1) return 'day';
  if (days <= 31) return 'month';
  if (days <= 366) return 'year';
  return undefined;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const isoDay = (v: unknown): string | null => {
  const s = str(v);
  return s && Number.isFinite(Date.parse(s)) ? s.slice(0, 10) : null;
};

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export async function searxngSearch(base: string, req: SearxngRequest, opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<SearxngOutcome> {
  const url = new URL(searchUrl(base));
  url.searchParams.set('q', req.query.slice(0, 2000));
  url.searchParams.set('format', 'json');
  const range = timeRange(req.startDate);
  if (range) url.searchParams.set('time_range', range);
  if (req.categories?.length) url.searchParams.set('categories', req.categories.join(','));
  if (req.language) url.searchParams.set('language', req.language);

  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const fetchImpl = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'Codoptic/1.0 (local SearXNG client)' },
      redirect: 'error',
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
    });
  } catch (err) {
    if ((err as { name?: string }).name === 'AbortError') throw err;
    throw new SearxngError('SearXNG could not be reached.');
  }
  if (res.status === 403) throw new SearxngError('SearXNG refused the JSON format. Its settings must allow format json.', 403);
  if (!res.ok) throw new SearxngError(`SearXNG answered HTTP ${res.status}.`, res.status);
  let body: {
    results?: Array<{ url?: unknown; title?: unknown; content?: unknown; publishedDate?: unknown; engines?: unknown; engine?: unknown }>;
    unresponsive_engines?: unknown;
  };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    throw new SearxngError('SearXNG did not return JSON.');
  }

  const notes: string[] = [];
  const dead = Array.isArray(body.unresponsive_engines)
    ? body.unresponsive_engines.map((pair) => (Array.isArray(pair) ? `${String(pair[0])}${pair[1] ? ` (${String(pair[1])})` : ''}` : String(pair)))
    : [];
  if (dead.length) notes.push(`SearXNG: did not answer: ${dead.join(', ')}.`);

  const include = req.includeDomains?.map((d) => d.toLowerCase().replace(/^www\./, '')) ?? [];
  const exclude = req.excludeDomains?.map((d) => d.toLowerCase().replace(/^www\./, '')) ?? [];
  const onList = (host: string, list: string[]) => list.some((d) => host === d || host.endsWith(`.${d}`));

  const results: Array<SearchResult & { sources: string[] }> = [];
  for (const r of body.results ?? []) {
    const link = str(r.url);
    if (!link || !/^https?:\/\//i.test(link)) continue;
    const host = hostOf(link);
    if (include.length && !onList(host, include)) continue;
    if (exclude.length && onList(host, exclude)) continue;
    const published = isoDay(r.publishedDate);
    if (req.startDate && published && published < req.startDate) continue;
    const engines = Array.isArray(r.engines) ? r.engines.filter((e): e is string => typeof e === 'string') : str(r.engine) ? [str(r.engine)!] : [];
    results.push({
      index: results.length,
      title: str(r.title),
      url: link,
      published_date: published,
      highlights: str(r.content),
      sources: [engines.length ? `SearXNG: ${engines.join(', ')}` : 'SearXNG'],
    });
    if (results.length >= req.numResults) break;
  }
  return { results, notes };
}

// ---- Managed container through Docker -------------------------------------------------------------------------------

export interface DockerResult {
  /** Exit code, or 'ENOENT' when the docker program is not installed. */
  code: number | 'ENOENT';
  stdout: string;
  stderr: string;
}
export type DockerRun = (args: string[]) => Promise<DockerResult>;

/** Runs docker with an argument list, never through a shell. */
export const dockerRun: DockerRun = (args) =>
  new Promise((resolve) => {
    execFile('docker', args, { timeout: args[0] === 'pull' ? 20 * 60_000 : DOCKER_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return resolve({ code: 'ENOENT', stdout: '', stderr: '' });
      resolve({ code: typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1, stdout: String(stdout), stderr: String(stderr) });
    });
  });

export type ManagedState = 'docker_missing' | 'daemon_down' | 'image_missing' | 'stopped' | 'running' | 'unhealthy';

export interface ManagedStatus {
  state: ManagedState;
  port: number;
  imageMb: number;
}

export interface ManagedOptions {
  run?: DockerRun;
  port?: number;
  fetchImpl?: typeof fetch;
  /** The folder for settings.yml. Defaults to the search state folder. */
  configDir?: string;
}

/** Is the local instance answering? A reply of any kind counts as up, since the front page is plain HTML. */
async function answers(port: number, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(`${managedAddress(port)}/`, { redirect: 'error', signal: AbortSignal.timeout(3_000) });
    return res.status < 500;
  } catch {
    return false;
  }
}

export async function managedStatus(opts: ManagedOptions = {}): Promise<ManagedStatus> {
  const run = opts.run ?? dockerRun;
  const port = opts.port ?? SEARXNG_PORT;
  const base = { port, imageMb: SEARXNG_IMAGE_MB };
  const version = await run(['version', '--format', '{{.Server.Version}}']);
  if (version.code === 'ENOENT') return { ...base, state: 'docker_missing' };
  if (version.code !== 0) return { ...base, state: 'daemon_down' };
  const image = await run(['image', 'inspect', SEARXNG_IMAGE]);
  if (image.code !== 0) return { ...base, state: 'image_missing' };
  const state = await run(['container', 'inspect', '--format', '{{.State.Running}}', SEARXNG_CONTAINER]);
  if (state.code !== 0 || state.stdout.trim() !== 'true') return { ...base, state: 'stopped' };
  return { ...base, state: (await answers(port, opts.fetchImpl)) ? 'running' : 'unhealthy' };
}

/** Writes settings.yml once. The secret is kept between starts, so existing sessions stay valid. */
export async function ensureSearxngConfig(configDir: string): Promise<void> {
  await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
  const file = path.join(configDir, 'settings.yml');
  try {
    await fs.access(file);
    return;
  } catch {
    // Not written yet.
  }
  const secret = randomBytes(32).toString('hex');
  const yaml = [
    'use_default_settings: true',
    'general:',
    '  instance_name: Codoptic local search',
    'server:',
    `  secret_key: "${secret}"`,
    '  limiter: false',
    '  image_proxy: false',
    'search:',
    '  formats:',
    '    - html',
    '    - json',
    '',
  ].join('\n');
  await writeFileAtomic(file, yaml, 0o600);
}

export const searxngConfigDir = () => path.join(searchFolder(), 'searxng');

/** Starts the managed instance. An image that is missing is only pulled when the person asked for it. */
export async function startManaged(opts: ManagedOptions & { download?: boolean } = {}): Promise<{ status: ManagedStatus; needsDownload: boolean }> {
  const run = opts.run ?? dockerRun;
  const port = opts.port ?? SEARXNG_PORT;
  const before = await managedStatus({ ...opts, run, port });
  if (before.state === 'docker_missing' || before.state === 'daemon_down') throw new SearxngError(before.state === 'docker_missing' ? 'Docker is not installed. Install Docker Desktop, then try again.' : 'Docker is installed but not running. Open Docker Desktop, then try again.');
  if (before.state === 'image_missing') {
    if (!opts.download) return { status: before, needsDownload: true };
    const pulled = await run(['pull', SEARXNG_IMAGE]);
    if (pulled.code !== 0) throw new SearxngError('The SearXNG image could not be downloaded. Check the connection and try again.');
  }
  if (before.state === 'running' || before.state === 'unhealthy') return { status: before, needsDownload: false };

  const configDir = opts.configDir ?? searxngConfigDir();
  await ensureSearxngConfig(configDir);
  // A container that exists but is stopped is started again; otherwise one is created.
  const exists = await run(['container', 'inspect', SEARXNG_CONTAINER]);
  const started =
    exists.code === 0
      ? await run(['start', SEARXNG_CONTAINER])
      : await run([
          'run',
          '-d',
          '--name',
          SEARXNG_CONTAINER,
          '--restart',
          'unless-stopped',
          '-p',
          `127.0.0.1:${port}:8080`,
          '--cap-drop',
          'ALL',
          '--cap-add',
          'CHOWN',
          '--cap-add',
          'DAC_OVERRIDE',
          '--cap-add',
          'SETGID',
          '--cap-add',
          'SETUID',
          '-v',
          `${configDir}:/etc/searxng:rw`,
          '-e',
          `SEARXNG_BASE_URL=${managedAddress(port)}/`,
          SEARXNG_IMAGE,
        ]);
  if (started.code !== 0) throw new SearxngError('The SearXNG container could not be started.');

  // Give it a little time to answer before reporting it.
  let status = await managedStatus({ ...opts, run, port });
  for (let i = 0; i < 20 && status.state !== 'running'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    status = await managedStatus({ ...opts, run, port });
  }
  return { status, needsDownload: false };
}

export async function stopManaged(opts: ManagedOptions = {}): Promise<ManagedStatus> {
  const run = opts.run ?? dockerRun;
  const stopped = await run(['stop', SEARXNG_CONTAINER]);
  // A container that was never created has nothing to stop, which is the same outcome.
  if (stopped.code === 'ENOENT') throw new SearxngError('Docker is not installed. Install Docker Desktop, then try again.');
  return managedStatus({ ...opts, run });
}
