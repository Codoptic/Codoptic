import { promises as fs } from 'node:fs';
import path from 'node:path';
import { redactSecretText } from '@/lib/security/secrets';
import { gh as runGh, type GhResult } from '../pullRequests/gh';

/**
 * Reads the checks of a commit or a pull request, and a web address, for a wait that wakes the conversation when they finish.
 * Reads only; nothing here changes the repository or the address. Checks are read with the GitHub CLI (`gh`), which the person
 * has signed in, so a missing or signed-out `gh` is said at once rather than waited on.
 */

/** The first look after a wait starts is at once; each quiet look doubles the gap, up to ten minutes. */
const FIRST_GAP_MS = 30_000;
const LONGEST_GAP_MS = 10 * 60_000;
/** No check has started on the commit by then: the person is told once, and the wait ends. */
export const NO_CHECKS_LIMIT_MS = 15 * 60_000;
const ADDRESS_TIMEOUT_MS = 15_000;
const MAX_FACT_LINES = 10;

export type WatchOutcome = 'pending' | 'passed' | 'failed' | 'no_checks' | 'unavailable';
export interface WatchLook {
  outcome: WatchOutcome;
  /** What was seen, in plain words, for the wake message. */
  facts: string;
  /** Unavailable only: what to tell the person, in plain words. */
  message?: string;
}

export interface CheckRun { name: string; status: string; conclusion: string | null; url: string }
export interface CommitStatus { context: string; state: string; url: string }

const PASSING = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

/** The gap before look number `looks` (0 for the first). */
export function ciGapMs(looks: number): number {
  return Math.min(FIRST_GAP_MS * 2 ** Math.max(0, looks), LONGEST_GAP_MS);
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
export const isChecksRef = (ref: string): boolean => /^[0-9a-f]{7,40}$/i.test(ref) || /^#?\d+$/.test(ref) || /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/.test(ref);

const unavailable = (message: string): WatchLook => ({ outcome: 'unavailable', facts: '', message });

/**
 * Reads the checks for a commit or a pull request in `cwd`. `unavailable` when gh is missing, signed out or cannot read the
 * commit (the wait cannot be watched); `pending` with a reason when gh failed for a passing reason, so the wait goes on.
 */
export async function readChecks(cwd: string, ref: string, gh: Gh = runGh): Promise<WatchLook> {
  let sha = ref.replace(/^#/, '');
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
    const pr = await gh(['pr', 'view', ref, '--json', 'headRefOid'], cwd);
    if (!pr.ok) return fromGhFailure(pr, `pull request ${ref}`);
    try {
      sha = String((JSON.parse(pr.stdout) as { headRefOid?: string }).headRefOid ?? '');
    } catch {
      sha = '';
    }
    if (!sha) return unavailable(`Codoptic could not find the commit of pull request ${ref}.`);
  }
  const runs = await gh(['api', `repos/:owner/:repo/commits/${sha}/check-runs?per_page=100`], cwd);
  if (!runs.ok) return fromGhFailure(runs, `commit ${sha.slice(0, 7)}`);
  const status = await gh(['api', `repos/:owner/:repo/commits/${sha}/status`], cwd);
  if (!status.ok) return fromGhFailure(status, `commit ${sha.slice(0, 7)}`);
  const checkRuns = parseRuns(runs.stdout);
  const statuses = parseStatuses(status.stdout);
  const summary = summariseChecks(checkRuns, statuses);
  const label = `commit ${sha.slice(0, 7)}`;
  return { outcome: summary.outcome, facts: redactSecretText(`${label}: ${summary.facts}`.trim()) };
}

function fromGhFailure(result: Extract<GhResult, { ok: false }>, what: string): WatchLook {
  if (result.kind === 'signed_out' || result.kind === 'missing') return unavailable(result.message);
  // A failure that may pass on its own (a network blip, a timeout) leaves the wait on; it is looked at again.
  return { outcome: 'pending', facts: `Could not read ${what} just now: ${result.message}` };
}

function parseRuns(text: string): CheckRun[] {
  try {
    const data = JSON.parse(text) as { check_runs?: Array<{ name?: string; status?: string; conclusion?: string | null; html_url?: string }> };
    return (data.check_runs ?? []).map((run) => ({ name: String(run.name ?? 'check'), status: String(run.status ?? ''), conclusion: run.conclusion ?? null, url: String(run.html_url ?? '') }));
  } catch {
    return [];
  }
}

function parseStatuses(text: string): CommitStatus[] {
  try {
    const data = JSON.parse(text) as { statuses?: Array<{ context?: string; state?: string; target_url?: string }> };
    return (data.statuses ?? []).map((item) => ({ context: String(item.context ?? 'status'), state: String(item.state ?? ''), url: String(item.target_url ?? '') }));
  } catch {
    return [];
  }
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
