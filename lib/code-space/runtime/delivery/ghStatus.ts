import { gh } from '../pullRequests/gh';

/**
 * Whether the GitHub CLI can be used, checked before "Start work from issues" is switched on. Read with `gh auth status` (local
 * to gh) and kept for a minute, so the page's reloads do not run it each time.
 */
export type GithubStatus = { ready: true } | { ready: false; title: string; how: string };

const CACHE_MS = 60_000;
let cached: { at: number; value: GithubStatus } | null = null;

export function resetGithubStatusCache(): void {
  cached = null;
}

export async function githubStatus(now = Date.now()): Promise<GithubStatus> {
  if (cached && now - cached.at < CACHE_MS) return cached.value;
  const result = await gh(['auth', 'status'], process.cwd(), 15_000);
  const value: GithubStatus = result.ok
    ? { ready: true }
    : result.kind === 'missing'
      ? { ready: false, title: 'The GitHub CLI (gh) is not installed', how: 'Install it with Homebrew (brew install gh), then run gh auth login in Terminal and come back here.' }
      : result.kind === 'signed_out'
        ? { ready: false, title: 'The GitHub CLI (gh) is not signed in', how: 'Run gh auth login in Terminal, then come back here.' }
        : { ready: false, title: 'The GitHub CLI (gh) could not be checked', how: result.message };
  cached = { at: now, value };
  return value;
}
