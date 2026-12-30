'use client';

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Board, CanvasNote, Design, DesignOp } from '@/lib/codesign/types';
import { boardSrcdoc } from '../canvas/boardSrcdoc';
import { resizeOps } from '../canvas/arrange';
import { boardScreenRect, pageBounds, visibleBoards } from '../canvas/visible';
import { gapsTo, snapMove, type Gap, type Guide } from '../canvas/snap';
import { panBy, worldToScreen, wheelToView, type View } from '../canvas/viewport';

const MARGIN = 240;
const SNAP_PX = 6;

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

type Drag =
  | { kind: 'pan'; x: number; y: number; view: View }
  | { kind: 'move'; x: number; y: number; zoom: number; ids: string[] }
  | { kind: 'resize'; id: string; x: number; y: number; zoom: number };

/** What a drag shows while it runs: the offset, the size change, and the snapping guides and distances. */
interface Live {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  guides: Guide[];
  gaps: Gap[];
}

const NO_LIVE: Live = { dx: 0, dy: 0, dw: 0, dh: 0, guides: [], gaps: [] };

/**
 * The endless canvas. Boards are sandboxed frames with pointer events off, so every click and drag comes to the host, which
 * draws the selection, the snapping guides and the distances. Boards outside the window are not mounted at all.
 */
export function Canvas({ design, pageId, view, onView, selected, onSelect, onAct, panHeld, onSize }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [live, setLive] = useState<Live | null>(null);
  // Kept in state, not read from the ref, so what is drawn follows the drag as it runs.
  const [active, setActive] = useState<Drag | null>(null);
  const drag = useRef<Drag | null>(null);
  const liveRef = useRef<Live | null>(null);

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
  const chosen = boards.filter((b) => selected.includes(b.id));
  const single = chosen.length === 1 && !chosen[0]!.locked ? chosen[0]! : null;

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
    // Dragging a selected board moves the whole selection; dragging an unselected one moves only it.
    const ids = selected.includes(board.id) ? selected : [board.id];
    const started: Drag = { kind: 'move', x: e.clientX, y: e.clientY, zoom: view.zoom, ids };
    drag.current = started;
    setActive(started);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onHandleDown = (e: ReactPointerEvent, board: Board) => {
    e.stopPropagation();
    const started: Drag = { kind: 'resize', id: board.id, x: e.clientX, y: e.clientY, zoom: view.zoom };
    drag.current = started;
    setActive(started);
    liveRef.current = NO_LIVE;
    setLive(NO_LIVE);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pan') {
      onView(panBy(d.view, { dx: e.clientX - d.x, dy: e.clientY - d.y }));
      return;
    }
    const dx = (e.clientX - d.x) / d.zoom;
    const dy = (e.clientY - d.y) / d.zoom;
    if (d.kind === 'resize') {
      const next: Live = { dx: 0, dy: 0, dw: dx, dh: dy, guides: [], gaps: [] };
      liveRef.current = next;
      setLive(next);
      return;
    }
    // Move: snap the group's box to the other boards on the page, and show the distances to the nearest neighbours.
    const moving = design.boards.filter((b) => d.ids.includes(b.id));
    const others = boards.filter((b) => !d.ids.includes(b.id));
    const group = pageBounds(moving);
    if (!group) return;
    const raw = { x: group.x + dx, y: group.y + dy, w: group.w, h: group.h };
    const snapped = snapMove(raw, others, SNAP_PX / d.zoom);
    const placed = { ...raw, x: raw.x + snapped.dx, y: raw.y + snapped.dy };
    const next: Live = { dx: dx + snapped.dx, dy: dy + snapped.dy, dw: 0, dh: 0, guides: snapped.guides, gaps: gapsTo(placed, others) };
    liveRef.current = next;
    setLive(next);
  };

  const onUp = () => {
    const d = drag.current;
    const l = liveRef.current;
    drag.current = null;
    liveRef.current = null;
    setLive(null);
    setActive(null);
    if (!d || d.kind === 'pan' || !l) return;
    if (d.kind === 'move') {
      const ops: DesignOp[] = [];
      for (const id of d.ids) {
        const b = design.boards.find((x) => x.id === id);
        if (!b || b.locked) continue;
        const x = Math.round(b.x + l.dx);
        const y = Math.round(b.y + l.dy);
        if (x !== b.x || y !== b.y) ops.push({ op: 'board.set', board: id, set: { x, y } });
      }
      if (ops.length) onAct(ops, ops.length === 1 ? 'Moved a board' : `Moved ${ops.length} boards`);
      return;
    }
    if (single && single.id === d.id) {
      const ops = resizeOps(single, Math.round(l.dw), Math.round(l.dh));
      if (ops.length) onAct(ops, `Resized “${single.name}”`);
    }
  };

  useEffect(() => {
    // Releasing outside the canvas still ends the drag.
    const up = () => onUp();
    window.addEventListener('pointerup', up);
    return () => window.removeEventListener('pointerup', up);
  });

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
        const moving = live && active?.kind === 'move' && active.ids.includes(board.id) ? live : null;
        const resizing = live && active?.kind === 'resize' && active.id === board.id ? live : null;
        const shownBoard = { ...board, x: board.x + (moving?.dx ?? 0), y: board.y + (moving?.dy ?? 0), w: board.w + (resizing?.dw ?? 0), h: board.h + (resizing?.dh ?? 0) };
        const r = boardScreenRect(shownBoard, view);
        const isSelected = selected.includes(board.id);
        return (
          <div key={board.id} data-board={board.id} className="absolute" style={{ left: r.x, top: r.y, width: r.w, height: r.h }}>
            <div className="absolute -top-6 left-0 whitespace-nowrap text-xs text-ink-400" aria-hidden>{board.name}{board.locked ? ' · locked' : ''}</div>
            <iframe
              title={board.name}
              sandbox="allow-scripts"
              srcDoc={boardSrcdoc(design, board.id)}
              tabIndex={-1}
              className="pointer-events-none absolute left-0 top-0 origin-top-left border-0 bg-white"
              style={{ width: shownBoard.w, height: shownBoard.h, transform: `scale(${view.zoom})` }}
            />
            <div
              role="button"
              tabIndex={0}
              aria-label={`Select ${board.name}`}
              aria-pressed={isSelected}
              onPointerDown={(e) => onBoardDown(e, board)}
              className={`absolute inset-0 ${isSelected ? 'outline outline-2 -outline-offset-2 outline-accent' : 'hover:outline hover:outline-1 hover:-outline-offset-1 hover:outline-ink-500'}`}
            />
            {single && single.id === board.id ? (
              <div
                role="slider"
                aria-label={`Resize ${board.name}`}
                aria-valuenow={Math.round(shownBoard.w)}
                aria-valuetext={`${Math.round(shownBoard.w)} by ${Math.round(shownBoard.h)}`}
                tabIndex={0}
                onPointerDown={(e) => onHandleDown(e, board)}
                className="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-sm border border-accent bg-ink-950"
              />
            ) : null}
          </div>
        );
      })}
      {live?.guides.map((g, i) => <GuideLine key={`${g.axis}-${i}`} guide={g} view={view} />)}
      {live?.gaps.map((g) => <GapLabel key={g.side} gap={g} />)}
      {notes.map((note) => (
        <NoteView key={note.id} note={note} view={view} />
      ))}
      {boards.length === 0 ? <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-ink-400">This page has no boards yet.</p> : null}
    </div>
  );
}

function GuideLine({ guide, view }: { guide: Guide; view: View }) {
  if (guide.axis === 'x') {
    const at = worldToScreen(view, { x: guide.at, y: guide.from });
    const end = worldToScreen(view, { x: guide.at, y: guide.to });
    return <div aria-hidden className="pointer-events-none absolute w-px bg-accent" style={{ left: at.x, top: at.y, height: end.y - at.y }} />;
  }
  const at = worldToScreen(view, { x: guide.from, y: guide.at });
  const end = worldToScreen(view, { x: guide.to, y: guide.at });
  return <div aria-hidden className="pointer-events-none absolute h-px bg-accent" style={{ left: at.x, top: at.y, width: end.x - at.x }} />;
}

/** The distance to the nearest neighbour on one side, in pixels of the canvas. */
function GapLabel({ gap }: { gap: Gap }) {
  return (
    <div aria-hidden className="pointer-events-none absolute rounded bg-accent px-1 text-[11px] leading-4 text-ink-950" style={{ left: 8, top: 8 }}>
      {Math.round(gap.px)} px to the {gap.side}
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
