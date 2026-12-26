import type { RepoSourceConfig } from '@/lib/agent/repo/repoTypes';

/** What will be drawn: the folder on this Mac, or the GitHub address. Empty until one is given. Scanning first is a preview, not a step. */
export function repoTarget(source: RepoSourceConfig, folder: string): string {
  return (source.sourceType === 'github' ? source.repoUrl ?? '' : folder).trim();
}

/** Identifies one scan by the folder or address and the ignored folders. The token is left out on purpose. */
export function scanKey(path: string, ignored: string[], source: RepoSourceConfig): string {
  return JSON.stringify([source.sourceType, source.repoUrl ?? '', path, ignored]);
}

export function repoName(target: string): string {
  return target.split(/[/~]/).filter(Boolean).pop()?.replace(/\.git$/, '') || 'diagram';
}
