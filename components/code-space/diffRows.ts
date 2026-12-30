import { splitUnifiedDiffIntoHunks } from './diffHunks';

export type Row = { kind: 'added' | 'removed' | 'same' | 'gap'; old?: number; now?: number; text: string };

/** The rows of a unified diff with their line numbers in both versions. A gap marks where unchanged lines were left out. */
export function diffRows(diff: string): Row[] {
  const rows: Row[] = [];
  for (const [index, hunk] of splitUnifiedDiffIntoHunks(diff, '', '').entries()) {
    let old = Math.max(1, hunk.oldStart);
    let now = Math.max(1, hunk.newStart);
    if (index > 0 || hunk.oldStart > 1) rows.push({ kind: 'gap', text: index > 0 ? 'Unchanged lines' : `From line ${hunk.oldStart}` });
    for (const line of hunk.lines) {
      const text = line.slice(1);
      if (line.startsWith('+')) rows.push({ kind: 'added', now: now++, text });
      else if (line.startsWith('-')) rows.push({ kind: 'removed', old: old++, text });
      else rows.push({ kind: 'same', old: old++, now: now++, text });
    }
  }
  return rows;
}
