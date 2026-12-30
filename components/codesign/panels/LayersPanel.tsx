'use client';

/**
 * The board's tree of elements, named for a person. Select, multi-select, rename, hide, lock, and move by dragging or with
 * the keyboard. It follows the canvas: a selection on the canvas shows here, and a selection here selects on the canvas.
 * Rows are drawn in a window, so a board of a thousand elements stays quick.
 */
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Eye, EyeOff, Lock, Unlock, ChevronDown, ChevronRight } from 'lucide-react';
import type { Board, Design, DesignElement, DesignOp } from '@/lib/codesign/types';
import { findElement } from '@/components/codesign/editor/elements';
import { flattenLayers, keyMoveOps, moveOps, type LayerRow } from '@/lib/codesign/panels/layers';

export interface LayersPanelProps {
  design: Design;
  /** The board to show: the one the editor has open, or the one that holds the selection. */
  boardId: string | null;
  selected: string[];
  select: (board: string, element: string | null) => void;
  selectElements: (board: string, elements: string[]) => void;
  apply: (ops: DesignOp[], label: string, merge?: string) => void;
}

/** Row height: 36 px with a mouse, 44 px with a touch screen. */
const ROW = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 44 : 36;
const VIEW = 480;
const OVERSCAN = 8;
const VOID = new Set(['img', 'input', 'br', 'hr', 'video', 'svg', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text']);

export function LayersPanel({ design, boardId, selected, select, selectElements, apply }: LayersPanelProps) {
  const board: Board | undefined = design.boards.find((b) => b.id === boardId) ?? design.boards[0];
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; mode: 'before' | 'after' | 'inside' } | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dragging = useRef<string[]>([]);

  const rows: LayerRow[] = useMemo(() => (board ? flattenLayers(board.root, board.name, closed) : []), [board, closed]);
  const chosen = useMemo(() => new Set(selected), [selected]);
  const indexOf = useMemo(() => new Map(rows.map((r, i) => [r.id, i])), [rows]);
  const elementOf = (id: string): DesignElement | null => (board ? findElement(board.root, id) : null);

  // Follow the canvas: when the selection changes there, show the first selected row and keep it in view.
  useEffect(() => {
    const first = selected.find((id) => indexOf.has(id));
    if (!first) return;
    setFocusId(first);
    const at = indexOf.get(first)! * ROW;
    const list = listRef.current;
    if (list && (at < list.scrollTop || at + ROW > list.scrollTop + list.clientHeight)) {
      list.scrollTop = Math.max(0, at - VIEW / 3);
      setScrollTop(list.scrollTop);
    }
  }, [selected, indexOf]);

  if (!board) return <section aria-label="Layers" className="p-3 text-sm text-ink-300"><p>This design has no boards yet.</p></section>;

  const start = Math.max(0, Math.floor(scrollTop / ROW) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((scrollTop + VIEW) / ROW) + OVERSCAN);
  const visible = rows.slice(start, end);

  const chooseRow = (id: string, e?: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    setFocusId(id);
    if (e && (e.metaKey || e.ctrlKey)) {
      const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
      anchor.current = id;
      return selectElements(board.id, next);
    }
    if (e?.shiftKey && anchor.current && indexOf.has(anchor.current)) {
      const a = indexOf.get(anchor.current)!;
      const b = indexOf.get(id)!;
      const [lo, hi] = a < b ? [a, b] : [b, a];
      return selectElements(board.id, rows.slice(lo, hi + 1).map((r) => r.id));
    }
    anchor.current = id;
    select(board.id, id);
  };

  const run = (ops: DesignOp[] | null, label: string, emptyText?: string) => {
    if (!ops || !ops.length) return setMessage(emptyText ?? null);
    setMessage(null);
    apply(ops, label);
  };

  const toggleProp = (key: 'hidden' | 'locked', id: string) => {
    const ids = chosen.has(id) ? selected : [id];
    const row = rows.find((r) => r.id === id)!;
    const value = !(key === 'hidden' ? row.hidden : row.locked);
    const ops: DesignOp[] = ids.map((x) => ({ op: 'props', board: board.id, id: x, set: { [key]: value } }));
    run(ops, `${value ? (key === 'hidden' ? 'Hid' : 'Locked') : key === 'hidden' ? 'Showed' : 'Unlocked'} ${row.name}`);
  };

  const commitName = () => {
    if (!renaming) return;
    const id = renaming.id;
    const text = renaming.text.trim();
    setRenaming(null);
    const el = elementOf(id);
    if (!el || text === (el.name ?? '')) return;
    apply([{ op: 'props', board: board.id, id, set: { name: text } }], text ? `Renamed to ${text}` : 'Cleared the name');
  };

  const move = (ids: string[], target: { id: string; mode: 'before' | 'after' | 'inside' }, label: string) => {
    const outcome = moveOps(design, board.id, ids, target);
    if (!outcome.ok) return setMessage(outcome.detail);
    run(outcome.ops, label);
  };

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (renaming) return;
    const at = focusId ? indexOf.get(focusId) ?? 0 : 0;
    const row = rows[at];
    if (!row) return;
    const focusOn = (i: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, i))]!;
      setFocusId(r.id);
      const list = listRef.current;
      const top = indexOf.get(r.id)! * ROW;
      if (list && (top < list.scrollTop || top + ROW > list.scrollTop + list.clientHeight)) list.scrollTop = top - ROW;
    };
    if (e.altKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      const key = e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : e.key === 'ArrowRight' ? 'indent' : 'outdent';
      const ids = chosen.has(row.id) && selected.length > 1 ? selected : [row.id];
      const outcome = ids.length === 1 ? keyMoveOps(design, board.id, row.id, key) : null;
      if (!outcome) return setMessage('Move one element at a time with the keyboard.');
      if (!outcome.ok) return setMessage(outcome.detail);
      run(outcome.ops, `Moved ${row.name}`);
      return;
    }
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusOn(at + 1); break;
      case 'ArrowUp': e.preventDefault(); focusOn(at - 1); break;
      case 'Home': e.preventDefault(); focusOn(0); break;
      case 'End': e.preventDefault(); focusOn(rows.length - 1); break;
      case 'ArrowRight':
        e.preventDefault();
        if (row.hasChildren && closed.has(row.id)) setClosed((c) => { const n = new Set(c); n.delete(row.id); return n; });
        else if (row.hasChildren) focusOn(at + 1);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        if (row.hasChildren && !closed.has(row.id)) setClosed((c) => new Set(c).add(row.id));
        else if (row.parent) setFocusId(row.parent);
        break;
      case 'Enter': e.preventDefault(); chooseRow(row.id, e); break;
      case ' ': e.preventDefault(); chooseRow(row.id, { shiftKey: false, metaKey: true, ctrlKey: false }); break;
      case 'F2': e.preventDefault(); setRenaming({ id: row.id, text: elementOf(row.id)?.name ?? row.name }); break;
      default: break;
    }
  };

  const onDragStart = (id: string, e: DragEvent) => {
    dragging.current = chosen.has(id) ? selected : [id];
    e.dataTransfer.setData('text/plain', dragging.current.join(','));
    e.dataTransfer.effectAllowed = 'move';
  };
  const zoneOf = (e: DragEvent, row: LayerRow): 'before' | 'after' | 'inside' => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const y = (e.clientY - box.top) / box.height;
    const canHold = !VOID.has(row.tag);
    if (canHold && y > 0.3 && y < 0.7) return 'inside';
    return y < 0.5 ? 'before' : 'after';
  };
  const onDrop = (e: DragEvent, row: LayerRow) => {
    e.preventDefault();
    const zone = dropAt?.id === row.id ? dropAt.mode : zoneOf(e, row);
    setDropAt(null);
    const ids = dragging.current;
    dragging.current = [];
    if (!ids.length) return;
    if (zone === 'before' || zone === 'after') {
      if (row.parent === null) return setMessage('Nothing can go beside the board frame.');
    }
    move(ids, { id: row.id, mode: zone }, `Moved ${ids.length === 1 ? (elementOf(ids[0]!)?.name ?? 'an element') : `${ids.length} elements`}`);
  };

  return (
    <section aria-label="Layers" className="flex min-h-0 flex-col gap-2 p-3 text-sm text-ink-100">
      <div className="flex items-center gap-2">
        <label htmlFor="layers-board" className="text-xs text-ink-400">Board</label>
        <select id="layers-board" value={board.id} onChange={(e) => select(e.target.value, null)} className="min-h-9 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-2 text-sm md:min-h-8">
          {design.boards.map((b) => (
            <option key={b.id} value={b.id}>{b.name}</option>
          ))}
        </select>
      </div>
      <p className="text-xs text-ink-400" aria-live="polite">{message ?? `${rows.length} ${rows.length === 1 ? 'element' : 'elements'}`}</p>
      <div
        ref={listRef}
        role="tree"
        aria-label={`Layers of ${board.name}`}
        aria-multiselectable="true"
        tabIndex={0}
        onKeyDown={onKey}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        // Only when the list itself takes focus; a row's own focus is handled on the row.
        onFocus={(e) => { if (e.target === e.currentTarget && !focusId && rows[0]) setFocusId(rows[0].id); }}
        className="relative overflow-auto rounded-md border border-ink-800 focus-visible:outline-2 focus-visible:outline-accent"
        style={{ height: Math.min(VIEW, rows.length * ROW + 2) }}
      >
        <div style={{ height: rows.length * ROW, position: 'relative' }}>
          {visible.map((row, i) => {
            const index = start + i;
            const isSel = chosen.has(row.id);
            const isFocus = focusId === row.id;
            const el = elementOf(row.id);
            return (
              <div
                key={row.id}
                role="treeitem"
                aria-level={row.depth + 1}
                aria-selected={isSel}
                aria-expanded={row.hasChildren ? !closed.has(row.id) : undefined}
                aria-label={row.name}
                data-layer={row.id}
                tabIndex={isFocus ? 0 : -1}
                draggable={row.parent !== null}
                onDragStart={(e) => onDragStart(row.id, e)}
                onDragEnd={() => setDropAt(null)}
                onDragOver={(e) => {
                  e.preventDefault();
                  const mode = zoneOf(e, row);
                  if (!dropAt || dropAt.id !== row.id || dropAt.mode !== mode) setDropAt({ id: row.id, mode });
                }}
                onDrop={(e) => onDrop(e, row)}
                onClick={(e) => { e.currentTarget.focus(); chooseRow(row.id, e); }}
                onDoubleClick={() => setRenaming({ id: row.id, text: el?.name ?? row.name })}
                onFocus={() => setFocusId(row.id)}
                className={`absolute left-0 right-0 flex items-center gap-1 px-1 focus-visible:outline-2 focus-visible:outline-accent ${isSel ? 'bg-ink-800 text-ink-100' : 'text-ink-200 hover:bg-ink-850'} ${dropAt?.id === row.id && dropAt.mode === 'inside' ? 'ring-1 ring-accent' : ''} ${dropAt?.id === row.id && dropAt.mode === 'before' ? 'shadow-[inset_0_2px_0_0_var(--accent)]' : ''} ${dropAt?.id === row.id && dropAt.mode === 'after' ? 'shadow-[inset_0_-2px_0_0_var(--accent)]' : ''} ${row.hidden ? 'opacity-50' : ''}`}
                style={{ top: index * ROW, height: ROW, paddingLeft: 4 + row.depth * 16 }}
              >
                {row.hasChildren ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`${closed.has(row.id) ? 'Open' : 'Close'} ${row.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setClosed((c) => { const n = new Set(c); if (n.has(row.id)) n.delete(row.id); else n.add(row.id); return n; });
                    }}
                    className="flex h-9 w-6 shrink-0 items-center justify-center text-ink-400 hover:text-ink-100 md:h-7"
                  >
                    {closed.has(row.id) ? <ChevronRight size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
                  </button>
                ) : <span className="w-6 shrink-0" aria-hidden />}
                {renaming?.id === row.id ? (
                  <input
                    autoFocus
                    aria-label={`New name for ${row.name}`}
                    value={renaming.text}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenaming({ id: row.id, text: e.target.value })}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') commitName();
                      else if (e.key === 'Escape') setRenaming(null);
                    }}
                    onBlur={commitName}
                    className="min-h-8 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-2 text-sm"
                  />
                ) : (
                  <span className="min-w-0 flex-1 truncate">{row.name}</span>
                )}
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`${row.hidden ? 'Show' : 'Hide'} ${row.name}`}
                  aria-pressed={row.hidden}
                  onClick={(e) => { e.stopPropagation(); toggleProp('hidden', row.id); }}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-ink-400 hover:text-ink-100 md:h-7 md:w-7"
                >
                  {row.hidden ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`${row.locked ? 'Unlock' : 'Lock'} ${row.name}`}
                  aria-pressed={row.locked}
                  onClick={(e) => { e.stopPropagation(); toggleProp('locked', row.id); }}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-ink-400 hover:text-ink-100 md:h-7 md:w-7"
                >
                  {row.locked ? <Lock size={14} aria-hidden /> : <Unlock size={14} aria-hidden />}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
