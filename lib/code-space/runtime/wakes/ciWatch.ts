import { promises as fs } from 'node:fs';
import path from 'node:path';
import { redactSecretText } from '@/lib/security/secrets';
import { WAKE_HEADING } from '@/lib/code-space/clarificationAnswers';
import { gh as runGh, type GhResult } from '../pullRequests/gh';

/**
 * Reads the checks of a commit or a pull request, and a web address, for a wait that wakes the conversation when they finish.
 * Reads only; nothing here changes the repository or the address. Checks are read with the GitHub CLI (`gh`), which the person
 * has signed in, so a missing or signed-out `gh` is said at once rather than waited on.
 */

/** The gap between looks: 30 seconds at first, doubling while nothing changes. In the first hour it is at most 2 minutes. */
const FIRST_GAP_MS = 30_000;
const LONGEST_GAP_MS = 10 * 60_000;
const FIRST_HOUR_GAP_MS = 2 * 60_000;
const HOUR_MS = 3_600_000;
/** A pass is confirmed by a second look this long after the first: a second workflow may start later. */
export const CONFIRM_MS = 30_000;
/** No check has started on the commit by then: the person is told once, and the wait ends. */
export const NO_CHECKS_LIMIT_MS = 15 * 60_000;
const ADDRESS_TIMEOUT_MS = 15_000;
const MAX_FACT_LINES = 10;
const PAGE_SIZE = 100;
const MAX_PAGES = 50;

export type WatchOutcome = 'pending' | 'passed' | 'failed' | 'no_checks' | 'unavailable';
export interface WatchLook {
  outcome: WatchOutcome;
  /** What was seen, in plain words, for the wake message. */
  facts: string;
  /** Unavailable only: what to tell the person, in plain words. */
  message?: string;
  /** Checks seen on this look (runs and legacy statuses). A pass counts only when two looks agree on it. */
  runCount?: number;
}

export interface CheckRun { name: string; status: string; conclusion: string | null; url: string }
export interface CommitStatus { context: string; state: string; url: string }

const PASSING = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

/** The gap before look number `looks` (0 for the first), `elapsedMs` after the wait began. */
export function ciGapMs(looks: number, elapsedMs = 0): number {
  const gap = Math.min(FIRST_GAP_MS * 2 ** Math.max(0, looks), LONGEST_GAP_MS);
  return elapsedMs < HOUR_MS ? Math.min(gap, FIRST_HOUR_GAP_MS) : gap;
}

/** Sums up check runs and legacy commit statuses. A failure wins over a check still running. */
export function summariseChecks(runs: CheckRun[], statuses: CommitStatus[]): { outcome: WatchOutcome; facts: string } {
  if (runs.length + statuses.length === 0) return { outcome: 'no_checks', facts: '' };
  const failing: string[] = [];
  let running = 0;
  let passed = 0;
  for (const run of runs) {
    if (run.status !== 'completed') { running += 1; continue; }
    const conclusion = (run.conclusion ?? '').toUpperCase();
    if (PASSING.has(conclusion)) passed += 1;
    else failing.push(`${run.name} (${conclusion.toLowerCase() || 'no result'}) ${run.url}`.trim());
  }
  for (const status of statuses) {
    const state = status.state.toLowerCase();
    if (state === 'success') passed += 1;
    else if (state === 'pending') running += 1;
    else failing.push(`${status.context} (${state || 'no result'}) ${status.url}`.trim());
  }
  const total = runs.length + statuses.length;
  const lines = [`${total} check${total === 1 ? '' : 's'}: ${passed} passed, ${failing.length} failed, ${running} still running.`];
  if (failing.length) lines.push(...failing.slice(0, MAX_FACT_LINES).map((line) => `Failed: ${line}`));
  if (failing.length) return { outcome: 'failed', facts: lines.join('\n') };
  if (running) return { outcome: 'pending', facts: lines.join('\n') };
  return { outcome: 'passed', facts: lines.join('\n') };
}

export type Gh = (args: string[], cwd: string) => Promise<GhResult>;

/** A full commit id, a short one of seven or more hex digits, a pull request number, or a pull request link. */
export const isChecksRef = (ref: string): boolean => /^[0-9a-f]{7,40}$/i.test(ref) || /^#?\d+$/.test(ref) || PR_LINK.test(ref);
const PR_LINK = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/;

const unavailable = (message: string): WatchLook => ({ outcome: 'unavailable', facts: '', message });

/**
 * Reads the checks for a commit or a pull request. A pull request link names its own repository; a number or a commit id is read
 * in `cwd`'s repository. Everything is read in full (pages of one hundred), and a pass needs every check suite with runs to be
 * finished. `unavailable` when gh is missing or signed out, cannot read the commit, or its answer cannot be understood.
 */
export async function readChecks(cwd: string, ref: string, gh: Gh = runGh): Promise<WatchLook> {
  const link = PR_LINK.exec(ref);
  const repo = link ? `${link[1]}/${link[2]}` : ':owner/:repo';
  let sha = ref.replace(/^#/, '');
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
    const number = link ? link[0] : ref;
    const pr = await gh(['pr', 'view', number, '--json', 'headRefOid'], cwd);
    if (!pr.ok) return fromGhFailure(pr, `pull request ${ref}`);
    const headRef = parseJson(pr.stdout) as { headRefOid?: unknown } | null;
    sha = typeof headRef?.headRefOid === 'string' ? headRef.headRefOid : '';
    if (!sha) return unavailable(`Codoptic could not read the commit of pull request ${ref}.`);
  }
  const label = `commit ${sha.slice(0, 7)}`;
  const runs = await pages(cwd, gh, `repos/${repo}/commits/${sha}/check-runs`, 'check_runs', label);
  if (!runs.ok) return runs.look;
  const statuses = await pages(cwd, gh, `repos/${repo}/commits/${sha}/status`, 'statuses', label);
  if (!statuses.ok) return statuses.look;
  const suites = await pages(cwd, gh, `repos/${repo}/commits/${sha}/check-suites`, 'check_suites', label);
  if (!suites.ok) return suites.look;
  const summary = summariseChecks(runs.items.map(toRun), statuses.items.map(toStatus));
  const runCount = runs.items.length + statuses.items.length;
  // A suite with runs that is not finished means more checks may still come: not passed. Suites with no runs are left out.
  const unfinished = suites.items.filter((suite) => Number(suite.latest_check_runs_count ?? 0) > 0 && String(suite.status) !== 'completed').length;
  if (summary.outcome === 'passed' && unfinished > 0) return { outcome: 'pending', facts: redactSecretText(`${label}: ${unfinished} check suite${unfinished === 1 ? '' : 's'} still running.`), runCount };
  if (summary.outcome === 'no_checks' && suites.items.some((suite) => Number(suite.latest_check_runs_count ?? 0) > 0)) return { outcome: 'pending', facts: `${label}: checks are listed but not yet reported.`, runCount };
  return { outcome: summary.outcome, facts: redactSecretText(`${label}: ${summary.facts}`.trim()), runCount };
}

type Pages = { ok: true; items: Array<Record<string, unknown>> } | { ok: false; look: WatchLook };

/** Every page of a list endpoint, one hundred at a time, until the count it reports is reached. */
async function pages(cwd: string, gh: Gh, path: string, key: string, label: string): Promise<Pages> {
  const items: Array<Record<string, unknown>> = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = await gh(['api', `${path}?per_page=${PAGE_SIZE}&page=${page}`], cwd);
    if (!result.ok) return { ok: false, look: fromGhFailure(result, label) };
    const data = parseJson(result.stdout) as Record<string, unknown> | null;
    const list = data?.[key];
    if (!data || !Array.isArray(list)) return { ok: false, look: unavailable(`Codoptic could not read ${label}: the GitHub answer was not in the form it expects.`) };
    items.push(...(list as Array<Record<string, unknown>>));
    const total = Number(data.total_count ?? items.length);
    if (list.length < PAGE_SIZE || items.length >= total) break;
  }
  return { ok: true, items };
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};

function toRun(item: Record<string, unknown>): CheckRun {
  return { name: String(item.name ?? 'check'), status: String(item.status ?? ''), conclusion: typeof item.conclusion === 'string' ? item.conclusion : null, url: String(item.html_url ?? '') };
}

function toStatus(item: Record<string, unknown>): CommitStatus {
  return { context: String(item.context ?? 'status'), state: String(item.state ?? ''), url: String(item.target_url ?? '') };
}

/** Every failure is said, never waited on silently. Once a wait runs, the person is told once and it keeps looking. */
function fromGhFailure(result: Extract<GhResult, { ok: false }>, what: string): WatchLook {
  if (result.kind === 'signed_out' || result.kind === 'missing') return unavailable(result.message);
  return unavailable(`Codoptic could not read ${what}: ${result.message}`);
}

/** The line a person sees for a wait: what it waits for and since when. Undefined for a wait on time or a file alone. */
export function waitLine(wake: { ci?: { ref: string }; address?: { url: string; expect: string }; armedAt: number }): string | undefined {
  const since = clock(wake.armedAt);
  if (wake.ci) {
    const ref = /^[0-9a-f]{7,40}$/i.test(wake.ci.ref) ? wake.ci.ref.slice(0, 7) : wake.ci.ref.replace(/^#/, 'pull request ');
    return `Waiting for the checks on ${ref} since ${since}`;
  }
  if (wake.address) {
    let host = wake.address.url;
    try { host = new URL(wake.address.url).host; } catch { /* shown as written */ }
    return `Waiting for ${host} to show ${wake.address.expect} since ${since}`;
  }
  return undefined;
}

const clock = (at: number): string => {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

/** The person's own words in the conversation: their messages, not the wake messages the runtime writes itself. */
export function personNamedTexts(messages: Array<{ role: string; content: unknown }>): string[] {
  return messages
    .filter((message) => message.role === 'user' && typeof message.content === 'string' && !String(message.content).startsWith(WAKE_HEADING))
    .map((message) => String(message.content));
}

/** The address (with or without its trailing slash) appears in text the person or the project wrote. */
export function isNamedAddress(url: string, sources: string[]): boolean {
  const bare = url.replace(/\/+$/, '');
  // The address must end where the text does, or at a character that cannot continue a host name (so a longer host does not match).
  const named = new RegExp(`${bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9.-])`);
  return sources.some((text) => named.test(text));
}

/** The text of the project's own files that can name an address: its readme and its web or deploy settings. */
export async function projectTexts(root: string): Promise<string[]> {
  const names = ['README.md', 'README', 'package.json', 'vercel.json', 'netlify.toml', 'fly.toml', 'render.yaml', 'CHANGELOG.md'];
  const texts: string[] = [];
  for (const name of names) {
    const text = await fs.readFile(path.join(root, name), 'utf8').catch(() => '');
    if (text) texts.push(text.slice(0, 200_000));
  }
  return texts;
}

/** Reads a web address once: passed when its page shows the expected text, otherwise pending. Never throws. */
export async function readAddress(url: string, expect: string, fetcher: typeof fetch = fetch): Promise<WatchLook> {
  try {
    const response = await fetcher(url, { redirect: 'follow', signal: AbortSignal.timeout(ADDRESS_TIMEOUT_MS), headers: { accept: 'text/html,text/plain,application/json' } });
    const body = (await response.text()).slice(0, 500_000);
    if (response.ok && body.includes(expect)) return { outcome: 'passed', facts: `${url} shows "${expect}".` };
    return { outcome: 'pending', facts: `${url} does not show "${expect}" yet (${response.status}).` };
  } catch (error) {
    return { outcome: 'pending', facts: `${url} did not answer (${error instanceof Error ? error.message : 'error'}).` };
  }
}
