'use client';

import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { diffRows, type Row } from './diffRows';
import { commentRows, selectionRows, type CommentRow } from './lineNotes';

export { diffRows };

const FIRST_LINES = 120;

const LOOK: Record<Row['kind'], { row: string; sign: string; signClass: string }> = {
  added: { row: 'bg-[var(--rl-added)]', sign: '+', signClass: 'text-accent-cool' },
  removed: { row: 'bg-[var(--rl-removed)]', sign: '-', signClass: 'text-danger' },
  same: { row: '', sign: ' ', signClass: '' },
  gap: { row: 'bg-ink-850 text-ink-500', sign: ' ', signClass: '' },
};

/**
 * A file's changes with line numbers. Long lines wrap, so a phone shows all of every line.
 * With onNote, a line can be picked: click it, drag over several, or use the arrow keys (Shift extends, Enter comments, Escape clears).
 */
export function DiffView({ diff, name, onNote }: { diff: string; name: string; onNote?: (rows: Array<Pick<CommentRow, 'line' | 'text'>>) => void }) {
  const rows = useMemo(() => diffRows(diff), [diff]);
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST_LINES);
  // Picking works on the lines on screen only, so a range never includes a line that is hidden.
  const pickable = useMemo(() => commentRows(diff).filter((row) => all || row.at < FIRST_LINES), [diff, all]);
  const slot = useMemo(() => new Map(pickable.map((row, index) => [row.at, index])), [pickable]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

  const picked = anchor !== null && cursor !== null ? [Math.min(anchor, cursor), Math.max(anchor, cursor)] : null;
  const finish = (from: number | null, to: number | null) => {
    setDragging(false);
    setAnchor(null);
    setCursor(null);
    if (from !== null && to !== null && onNote) onNote(selectionRows(pickable, from, to).map(({ line, text }) => ({ line, text })));
  };

  // A press that ends anywhere on the page finishes the pick, even off the diff.
  useEffect(() => {
    if (!dragging) return;
    const up = () => finish(anchor, cursor);
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
    // finish reads the current anchor and cursor; the listener is rebuilt when either changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging, anchor, cursor]);

  if (!rows.length) return <p className="px-3 py-2 text-[13px] text-ink-400">No text changes to show.</p>;

  const move = (to: number, extend: boolean) => {
    const next = Math.max(0, Math.min(pickable.length - 1, to));
    if (!extend || anchor === null) setAnchor(next);
    setCursor(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!onNote || !pickable.length) return;
    const at = cursor ?? -1;
    if (event.key === 'ArrowDown') move(at + 1, event.shiftKey);
    else if (event.key === 'ArrowUp') move(cursor === null ? 0 : at - 1, event.shiftKey);
    else if (event.key === 'Enter' && cursor !== null) finish(anchor ?? cursor, cursor);
    else if (event.key === 'Escape') {
      setAnchor(null);
      setCursor(null);
      return;
    } else return;
    event.preventDefault();
  };

  return (
    <div
      className="overflow-hidden font-mono text-[13px] leading-5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      role="table"
      aria-label={onNote ? `Changes in ${name}. Arrow keys move, Shift and an arrow picks several lines, Enter comments on them.` : `Changes in ${name}`}
      tabIndex={onNote ? 0 : undefined}
      onKeyDown={onKeyDown}
    >
      {shown.map((row, index) => {
        const at = slot.get(index);
        const selected = at !== undefined && picked !== null && at >= picked[0]! && at <= picked[1]!;
        const pick = onNote && at !== undefined;
        return (
          <div
            key={index}
            role="row"
            aria-selected={pick ? selected : undefined}
            onMouseDown={pick ? () => { setAnchor(at as number); setCursor(at as number); setDragging(true); } : undefined}
            onMouseEnter={pick && dragging ? () => setCursor(at) : undefined}
            className={`flex ${LOOK[row.kind].row} ${pick ? 'cursor-pointer select-none' : ''} ${selected ? 'outline outline-1 -outline-offset-1 outline-accent' : ''}`}
          >
            <span role="cell" aria-label={row.kind === 'gap' ? undefined : `Line ${row.now ?? row.old}`} className="w-11 shrink-0 select-none pr-2 text-right tabular-nums text-ink-500">{row.now ?? row.old ?? ''}</span>
            <span role="cell" aria-label={row.kind === 'added' ? 'added' : row.kind === 'removed' ? 'removed' : undefined} className={`w-4 shrink-0 select-none ${LOOK[row.kind].signClass}`}>{LOOK[row.kind].sign}</span>
            <span role="cell" className="min-w-0 flex-1 whitespace-pre-wrap pr-3 [overflow-wrap:anywhere]">{row.text || ' '}</span>
          </div>
        );
      })}
      {rows.length > shown.length && (
        <button type="button" onClick={() => setAll(true)} className="ui-row w-full border-t border-ink-700 px-3 py-2 text-left font-sans text-[13px] text-accent hover:bg-ink-850">
          Show {rows.length - shown.length} more lines
        </button>
      )}
    </div>
  );
}
