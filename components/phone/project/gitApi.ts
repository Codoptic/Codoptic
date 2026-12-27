'use client';

import type { CommitFile, DiffView, GitResult, GitView, PullView } from '@/lib/remote/projectGit';
import { requestId } from '../connection';

/** The page's calls to the Mac's git. Read calls say what failed; a change is sent with one id, so a resend is counted once. */
const TRIES = 3;
const base = (projectId: string) => `/api/phone/projects/${encodeURIComponent(projectId)}`;

export class ReadProblem extends Error {}

async function readJson<T>(url: string): Promise<T> {
  const answer = await fetch(url, { cache: 'no-store' }).catch(() => null);
  if (!answer) throw new ReadProblem('No answer from your Mac. Check the connection and try again.');
  if (answer.status === 401) {
    location.reload();
    throw new ReadProblem('Unlock Codoptic to go on.');
  }
  const value = (await answer.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!answer.ok || !value) throw new ReadProblem(value?.error?.message ?? 'Git could not be read.');
  return value;
}

export const readGit = (projectId: string) => readJson<GitView>(`${base(projectId)}/git`);
export const readCommit = (projectId: string, hash: string) => readJson<{ hash: string; subject: string; files: CommitFile[] }>(`${base(projectId)}/git?commit=${encodeURIComponent(hash)}`);
export const readPull = (projectId: string) => readJson<{ pull: PullView | null; unavailable?: string }>(`${base(projectId)}/pull`);
export function readDiff(projectId: string, query: { path: string; staged?: boolean; commit?: string }): Promise<DiffView> {
  const params = new URLSearchParams({ path: query.path });
  if (query.staged) params.set('staged', '1');
  if (query.commit) params.set('commit', query.commit);
  return readJson<DiffView>(`${base(projectId)}/diff?${params}`);
}

/** Sends one git action. A change carries a request id, so a retry after a lost answer is not done twice. */
export async function doGit(projectId: string, action: Record<string, unknown>, changing = true): Promise<GitResult> {
  const full = changing ? { ...action, requestId: requestId() } : action;
  for (let attempt = 0; ; attempt++) {
    const answer = await fetch(`${base(projectId)}/git`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(full) }).catch(() => null);
    if (answer) {
      if (answer.status === 401) {
        location.reload();
        return { ok: false, code: 'locked', said: 'Unlock Codoptic to go on.' };
      }
      const value = (await answer.json().catch(() => null)) as (Partial<GitResult> & { error?: { message?: string } }) | null;
      if (value && typeof value.ok === 'boolean') return value as GitResult;
      return { ok: false, code: 'failed', said: value?.error?.message ?? 'Your Mac did not answer. Nothing was sent.' };
    }
    if (attempt >= TRIES - 1) return { ok: false, code: 'no_line', said: 'No answer from your Mac, so it may not have arrived. Check before you send it again.' };
    await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
  }
}

/** How long ago a git time (seconds since 1970) was, in a few words. */
export function ago(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at * 1000) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/** The letter and the word for a changed file. Untracked files say so, since git shows them as new. */
export function changeName(file: { kind: string; untracked: boolean }): { letter: string; word: string } {
  if (file.untracked) return { letter: '?', word: 'untracked' };
  const letters: Record<string, string> = { modified: 'M', new: 'A', deleted: 'D', renamed: 'R', copied: 'C', 'type changed': 'T', conflict: 'U' };
  return { letter: letters[file.kind] ?? '•', word: file.kind };
}

/** Each check's state as a word, with the colour class that goes with it. */
export const CHECK_TONE: Record<string, string> = { passed: 'text-accent-cool', failed: 'text-danger', running: 'text-warn', skipped: 'text-ink-400', other: 'text-ink-300' };

/** The text of a commit message kept on this phone for the session, so a reload does not lose it. */
export const messageKey = (projectId: string) => `codoptic.git.message:${projectId}`;
