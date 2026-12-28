import { applyAcceptedDiffHunks, splitUnifiedDiffIntoHunks, type DiffHunk, type DiffHunkStatus } from '@/components/code-space/diffHunks';
import { unifiedDiff } from '@/lib/code-space/lineDiff';

/** The hunks of one file's change, with the same ids the desktop review uses. */
export function hunksOf(filePath: string, before: string, after: string): DiffHunk[] {
  return splitUnifiedDiffIntoHunks(unifiedDiff(filePath, before, after), before, after);
}

export function applyHunks(before: string, hunks: DiffHunk[], accepted: ReadonlySet<string>): string {
  return applyAcceptedDiffHunks(before, hunks, accepted);
}

const rejectedIds = (status: DiffHunkStatus | undefined) => new Set(Object.entries(status ?? {}).filter(([, value]) => value === 'rejected').map(([id]) => id));

/** What Keep and check should write: every hunk that was not turned down. */
export function intendedAfter(filePath: string, before: string, after: string, status?: DiffHunkStatus): string {
  const hunks = hunksOf(filePath, before, after);
  const rejected = rejectedIds(status);
  return applyHunks(before, hunks, new Set(hunks.filter((hunk) => !rejected.has(hunk.id)).map((hunk) => hunk.id)));
}

const hunkRange = (hunk: DiffHunk) => {
  const start = Math.max(0, hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1);
  return { start, end: start + hunk.oldCount };
};

const startsWith = (lines: string[], prefix: string[]) => prefix.every((line, index) => lines[index] === line);

/**
 * Which hunks are already on disk. Null when the file is neither the old text, the new text, nor a mix of those hunks.
 */
export function appliedHunkIds(before: string, current: string, hunks: DiffHunk[]): Set<string> | null {
  if (current === before) return new Set();
  const all = new Set(hunks.map((hunk) => hunk.id));
  if (current === applyHunks(before, hunks, all)) return all;
  const originalLines = before.split('\n');
  const currentLines = current.split('\n');
  const ordered = [...hunks].sort((a, b) => a.oldStart - b.oldStart || a.index - b.index);
  const applied = new Set<string>();
  let origin = 0;
  let now = 0;
  for (const hunk of ordered) {
    const { start, end } = hunkRange(hunk);
    const gap = originalLines.slice(origin, start);
    if (!startsWith(currentLines.slice(now), gap) || currentLines.length - now < gap.length) return null;
    now += gap.length;
    const kept = originalLines.slice(start, end);
    const taken = hunk.lines.filter((line) => line.startsWith(' ') || line.startsWith('+')).map((line) => line.slice(1));
    const rest = currentLines.slice(now);
    if (startsWith(rest, taken) && rest.length >= taken.length) {
      applied.add(hunk.id);
      now += taken.length;
    } else if (startsWith(rest, kept) && rest.length >= kept.length) {
      now += kept.length;
    } else return null;
    origin = end;
  }
  const tail = originalLines.slice(origin);
  if (currentLines.slice(now).join('\n') !== tail.join('\n')) return null;
  return applied;
}

export function isPartialApply(filePath: string, before: string, after: string, current: string | null): boolean {
  if (current === null) return false;
  const applied = appliedHunkIds(before, current, hunksOf(filePath, before, after));
  return Boolean(applied && applied.size > 0 && current !== after && current !== before);
}
