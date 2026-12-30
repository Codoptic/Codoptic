import { gh, type GhResult } from '../pullRequests/gh';
import type { IssueEvent, IssueSnapshot } from './trust';

/**
 * The GitHub reads and writes delivery needs, all through `gh` with argument lists (see pullRequests/gh.ts). A rate limit is its
 * own kind of failure: the loop backs off for it and says so once, instead of retrying at once.
 */
export type Read<T> = { ok: true; value: T } | { ok: false; kind: 'rate_limited' | 'missing' | 'signed_out' | 'failed'; message: string };

export const isRateLimited = (message: string): boolean => /rate limit|secondary rate|abuse detection|API rate/i.test(message);

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

function fail(result: Extract<GhResult, { ok: false }>): Read<never> {
  if (result.kind !== 'failed') return { ok: false, kind: result.kind, message: result.message };
  return isRateLimited(result.message) ? { ok: false, kind: 'rate_limited', message: 'GitHub has rate-limited this Mac. Codoptic will look again later.' } : { ok: false, kind: 'failed', message: result.message };
}

function parseJson<T>(stdout: string, what: string): Read<T> {
  try {
    return { ok: true, value: JSON.parse(stdout) as T };
  } catch {
    return { ok: false, kind: 'failed', message: `GitHub returned something unexpected for ${what}.` };
  }
}

/** Open issues that carry the label, with the labels each one has now. */
export async function openIssuesWithLabel(cwd: string, label: string): Promise<Read<IssueSnapshot[]>> {
  const result = await gh(['issue', 'list', '--label', label, '--state', 'open', '--limit', '50', '--json', 'number,title,body,url,state,labels'], cwd);
  if (!result.ok) return fail(result);
  const parsed = parseJson<Array<{ number: number; title: string; body: string; url: string; state: string; labels: Array<{ name: string }> }>>(result.stdout, 'the issue list');
  if (!parsed.ok) return parsed;
  return { ok: true, value: parsed.value.map((issue) => ({ number: issue.number, title: issue.title ?? '', body: issue.body ?? '', url: issue.url, state: issue.state, labels: (issue.labels ?? []).map((item) => item.name) })) };
}

/** The issue's timeline events (labels added and removed), oldest first as GitHub gives them. */
export async function issueEvents(cwd: string, issue: number): Promise<Read<IssueEvent[]>> {
  const result = await gh(['api', `repos/:owner/:repo/issues/${issue}/events?per_page=100`], cwd);
  if (!result.ok) return fail(result);
  const parsed = parseJson<Array<{ id: number; event: string; label?: { name?: string }; actor?: { login?: string } | null; created_at: string }>>(result.stdout, 'the issue events');
  if (!parsed.ok) return parsed;
  return {
    ok: true,
    value: parsed.value.map((event) => ({ id: event.id, event: event.event, label: event.label?.name, actor: event.actor?.login, createdAt: event.created_at })),
  };
}

/** The permission a person has on this repository (admin, maintain, write, triage, read or none), or undefined when unknown. */
export async function permissionOf(cwd: string, login: string): Promise<Read<string | undefined>> {
  if (!LOGIN.test(login)) return { ok: true, value: undefined };
  const result = await gh(['api', `repos/:owner/:repo/collaborators/${login}/permission`, '--jq', '.permission'], cwd);
  if (!result.ok) {
    // A user who is not a collaborator answers 404: that is "no permission", not a failure.
    return /not found|404/i.test(result.message) ? { ok: true, value: 'none' } : fail(result);
  }
  return { ok: true, value: result.stdout.trim() || undefined };
}

/** PUBLIC, PRIVATE or INTERNAL. Unknown reads as PUBLIC, the safe side for pictures. */
export async function visibilityOf(cwd: string): Promise<Read<'PUBLIC' | 'PRIVATE' | 'INTERNAL'>> {
  const result = await gh(['repo', 'view', '--json', 'visibility', '--jq', '.visibility'], cwd);
  if (!result.ok) return fail(result);
  const value = result.stdout.trim().toUpperCase();
  return { ok: true, value: value === 'PRIVATE' || value === 'INTERNAL' ? value : 'PUBLIC' };
}
