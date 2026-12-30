'use client';

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Board, CanvasNote, Design, DesignOp } from '@/lib/codesign/types';
import { boardSrcdoc } from '../canvas/boardSrcdoc';
import { boardScreenRect, visibleBoards } from '../canvas/visible';
import { panBy, worldToScreen, wheelToView, type View } from '../canvas/viewport';

const MARGIN = 240;

interface Props {
  design: Design;
  pageId: string;
  view: View;
  onView: (view: View) => void;
  selected: string[];
  onSelect: (ids: string[], shift: boolean) => void;
  onAct: (ops: DesignOp[], label: string) => void;
  panHeld: boolean;
  onSize: (size: { w: number; h: number }) => void;
}

/**
 * The endless canvas. Boards are sandboxed frames with pointer events off, so every click and drag comes to the host, which
 * draws the selection and the move. Boards outside the window are not mounted at all.
 */
export function Canvas({ design, pageId, view, onView, selected, onSelect, onAct, panHeld, onSize }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [moving, setMoving] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const drag = useRef<{ kind: 'pan'; x: number; y: number; view: View } | { kind: 'move'; id: string; x: number; y: number; zoom: number } | null>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const next = { w: r.width, h: r.height };
      setSize(next);
      onSize(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [onSize]);

  // Wheel and pinch need passive false so the page itself does not scroll or zoom.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      onView(wheelToView(view, { deltaX: e.deltaX, deltaY: e.deltaY, ctrlKey: e.ctrlKey, anchor: { x: e.clientX - r.left, y: e.clientY - r.top } }));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [view, onView]);

  const boards = design.boards.filter((b) => b.page === pageId);
  const shown = visibleBoards(boards, view, size, MARGIN);
  const notes = design.notes.filter((n) => n.page === pageId);

  const startPan = (e: ReactPointerEvent) => {
    drag.current = { kind: 'pan', x: e.clientX, y: e.clientY, view };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onBackground = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button === 1 || panHeld || e.button === 0) {
      if (e.button === 0 && !panHeld) onSelect([], false);
      startPan(e);
    }
  };

  const onBoardDown = (e: ReactPointerEvent, board: Board) => {
    if (e.button !== 0 || panHeld) return;
    e.stopPropagation();
    onSelect([board.id], e.shiftKey);
    if (board.locked) return;
    drag.current = { kind: 'move', id: board.id, x: e.clientX, y: e.clientY, zoom: view.zoom };
    setMoving({ id: board.id, dx: 0, dy: 0 });
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pan') {
      onView(panBy(d.view, { dx: e.clientX - d.x, dy: e.clientY - d.y }));
    } else {
      setMoving({ id: d.id, dx: (e.clientX - d.x) / d.zoom, dy: (e.clientY - d.y) / d.zoom });
    }
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === 'move') {
      setMoving((m) => {
        if (m && (Math.abs(m.dx) > 0.5 || Math.abs(m.dy) > 0.5)) {
          const board = design.boards.find((b) => b.id === d.id);
          if (board) onAct([{ op: 'board.set', board: board.id, set: { x: Math.round(board.x + m.dx), y: Math.round(board.y + m.dy) } }], `Moved “${board.name}”`);
        }
        return null;
      });
    }
  };

  return (
    <div
      ref={box}
      data-testid="canvas"
      onPointerDown={onBackground}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      className={`relative min-h-0 flex-1 touch-none overflow-hidden bg-ink-950 ${panHeld ? 'cursor-grab' : ''}`}
      style={{ backgroundImage: 'radial-gradient(circle, var(--ink-700, #2a2f3a) 1px, transparent 1px)', backgroundSize: `${24 * view.zoom}px ${24 * view.zoom}px`, backgroundPosition: `${-view.x * view.zoom}px ${-view.y * view.zoom}px` }}
    >
      {shown.map((board) => {
        const r = boardScreenRect(moving?.id === board.id ? { ...board, x: board.x + moving.dx, y: board.y + moving.dy } : board, view);
        const isSelected = selected.includes(board.id);
        return (
          <div key={board.id} data-board={board.id} className="absolute" style={{ left: r.x, top: r.y, width: r.w, height: r.h }}>
            <div className="absolute -top-6 left-0 whitespace-nowrap text-xs text-ink-400" aria-hidden>{board.name}</div>
            <iframe
              title={board.name}
              sandbox=""
              srcDoc={boardSrcdoc(board, design.tokens)}
              tabIndex={-1}
              className="pointer-events-none absolute left-0 top-0 origin-top-left border-0 bg-white"
              style={{ width: board.w, height: board.h, transform: `scale(${view.zoom})` }}
            />
            <div
              role="button"
              tabIndex={0}
              aria-label={`Select ${board.name}`}
              aria-pressed={isSelected}
              onPointerDown={(e) => onBoardDown(e, board)}
              className={`absolute inset-0 ${isSelected ? 'outline outline-2 -outline-offset-2 outline-accent' : 'hover:outline hover:outline-1 hover:-outline-offset-1 hover:outline-ink-500'}`}
            />
          </div>
        );
      })}
      {notes.map((note) => (
        <NoteView key={note.id} note={note} view={view} />
      ))}
      <Hint empty={design.boards.length === 0} />
    </div>
  );
}

/** A note is drawn at its world size and scaled with the canvas, so its words shrink with the view and stay in the box. */
function NoteView({ note, view }: { note: CanvasNote; view: View }) {
  const at = worldToScreen(view, { x: note.x, y: note.y });
  return (
    <div
      data-note={note.id}
      className="absolute origin-top-left overflow-hidden rounded-md bg-yellow-200 p-2 text-sm text-ink-950 shadow"
      style={{ left: at.x, top: at.y, width: note.w, height: note.h, transform: `scale(${view.zoom})` }}
    >
      {note.text}
    </div>
  );
}

function Hint({ empty }: { empty: boolean }) {
  if (!empty) return null;
  return <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-ink-400">This page has no boards yet.</p>;
}

