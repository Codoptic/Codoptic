'use client';

import { useMemo, useState } from 'react';
import { splitUnifiedDiffIntoHunks } from './diffHunks';

const FIRST_LINES = 120;

type Row = { kind: 'added' | 'removed' | 'same' | 'gap'; old?: number; now?: number; text: string };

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

const LOOK: Record<Row['kind'], { row: string; sign: string; signClass: string }> = {
  added: { row: 'bg-[var(--rl-added)]', sign: '+', signClass: 'text-accent-cool' },
  removed: { row: 'bg-[var(--rl-removed)]', sign: '-', signClass: 'text-danger' },
  same: { row: '', sign: ' ', signClass: '' },
  gap: { row: 'bg-ink-850 text-ink-500', sign: ' ', signClass: '' },
};

/** A file's changes with line numbers. Long lines wrap, so a phone shows all of every line. */
export function DiffView({ diff, name }: { diff: string; name: string }) {
  const rows = useMemo(() => diffRows(diff), [diff]);
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST_LINES);
  if (!rows.length) return <p className="px-3 py-2 text-[13px] text-ink-400">No text changes to show.</p>;
  return (
    <div className="overflow-hidden font-mono text-[13px] leading-5" role="table" aria-label={`Changes in ${name}`}>
      {shown.map((row, index) => (
        <div key={index} role="row" className={`flex ${LOOK[row.kind].row}`}>
          <span role="cell" aria-label={row.kind === 'gap' ? undefined : `Line ${row.now ?? row.old}`} className="w-11 shrink-0 select-none pr-2 text-right tabular-nums text-ink-500">{row.now ?? row.old ?? ''}</span>
          <span role="cell" aria-label={row.kind === 'added' ? 'added' : row.kind === 'removed' ? 'removed' : undefined} className={`w-4 shrink-0 select-none ${LOOK[row.kind].signClass}`}>{LOOK[row.kind].sign}</span>
          <span role="cell" className="min-w-0 flex-1 whitespace-pre-wrap pr-3 [overflow-wrap:anywhere]">{row.text || ' '}</span>
        </div>
      ))}
      {rows.length > shown.length && (
        <button type="button" onClick={() => setAll(true)} className="ui-row w-full border-t border-ink-700 px-3 py-2 text-left font-sans text-[13px] text-accent hover:bg-ink-850">
          Show {rows.length - shown.length} more lines
        </button>
      )}
    </div>
  );
}
