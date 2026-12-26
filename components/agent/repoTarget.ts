import type { RepoSourceConfig } from '@/lib/agent/repo/repoTypes';

/** What will be drawn: the folder on this Mac, or the GitHub address. Empty until one is given. Scanning first is a preview, not a step. */
export function repoTarget(source: RepoSourceConfig, folder: string): string {
  return (source.sourceType === 'github' ? source.repoUrl ?? '' : folder).trim();
}

export function repoName(target: string): string {
  return target.split(/[/~]/).filter(Boolean).pop()?.replace(/\.git$/, '') || 'diagram';
}
