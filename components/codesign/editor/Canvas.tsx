'use client';

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Board, CanvasNote, Design, DesignElement, DesignOp } from '@/lib/codesign/types';
import type { BoxReport } from '@/lib/codesign/preview';
import { boardSrcdoc } from '../canvas/boardSrcdoc';
import { boardScreenRect, pageBounds, visibleBoards } from '../canvas/visible';
import { gapsTo, snapMove, type Gap, type Guide } from '../canvas/snap';
import { panBy, worldToScreen, wheelToView, type View } from '../canvas/viewport';
import { insertionLine, type InsertLine } from '../canvas/insertion';
import { openFrameLink, type FrameLink } from './framePort';
import { findElement, isTextual, moveStyle, parentOf, reorderIndex, resizeStyle, textOf } from './elements';
import { levelDown, marqueeHits, outermostOf, outermostOfEach, toggleSelection } from '../canvas/selection';
import { screenToWorld } from '../canvas/viewport';
import { TextEditor } from './TextEditor';

const MARGIN = 240;

/** Each board's document, kept while the board and the tokens are the same objects, so a frame reloads only when its board changes. */
const documents = new WeakMap<Board, { tokens: unknown; html: string }>();
function documentFor(design: Design, board: Board): string {
  const hit = documents.get(board);
  if (hit && hit.tokens === design.tokens) return hit.html;
  const html = boardSrcdoc(design, board.id);
  documents.set(board, { tokens: design.tokens, html });
  return html;
}
const SNAP_PX = 6;

export type Boxes = Record<string, Record<string, BoxReport>>;
export interface ElementSelection { board: string; ids: string[] }

interface Props {
  design: Design;
  pageId: string;
  view: View;
  onView: (view: View) => void;
  boardSel: string[];
  onBoardSel: (ids: string[], shift: boolean) => void;
  elSel: ElementSelection | null;
  onElSel: (sel: ElementSelection | null) => void;
  boxes: Boxes;
  onBoxes: (board: string, boxes: Record<string, BoxReport>) => void;
  onAct: (ops: DesignOp[], label: string) => void;
  panHeld: boolean;
  onSize: (size: { w: number; h: number }) => void;
  editing: { board: string; id: string } | null;
  onEditing: (edit: { board: string; id: string } | null) => void;
  /** Told when a drag starts and ends, so other people's changes wait for it. */
  onBusy: (busy: boolean) => void;
}

/** A pointer press that is still being decided: the board, and where it started. */
type Drag =
  | { kind: 'pan'; x: number; y: number; view: View }
  | { kind: 'boards'; x: number; y: number; zoom: number; ids: string[] }
  | { kind: 'elements'; x: number; y: number; zoom: number; board: string; ids: string[]; start: Record<string, BoxReport>; layout: boolean }
  | { kind: 'resize'; x: number; y: number; zoom: number; board: string; id: string; start: BoxReport }
  /** A drag from empty canvas: the rectangle is in canvas pixels, from where it started to where it is now. */
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number };

interface Live { dx: number; dy: number; dw: number; dh: number; guides: Guide[]; gaps: Gap[]; insert: InsertLine | null }
const NO_LIVE: Live = { dx: 0, dy: 0, dw: 0, dh: 0, guides: [], gaps: [], insert: null };

/** Where a dragged element would land among its siblings in a row or column, with the line to draw there. */
function reorderTarget(root: DesignElement, id: string, boxes: Record<string, BoxReport>, drop: { x: number; y: number }) {
  const parent = parentOf(root, id);
  if (!parent) return null;
  const horizontal = !/column/.test(parent.style['flex-direction'] ?? '');
  const siblings = parent.children.filter((c): c is DesignElement => 'tag' in c && c.id !== id);
  const slots = siblings.map((x) => boxes[x.id]).filter((b): b is BoxReport => Boolean(b));
  const centres = slots.map((r) => (horizontal ? r.x + r.w / 2 : r.y + r.h / 2));
  const index = reorderIndex(centres, horizontal ? drop.x : drop.y);
  return { parentId: parent.id, index, horizontal, line: insertionLine(slots, index, horizontal) };
}

/**
 * The endless canvas. Each board is a sandboxed frame with pointer events off; a press on its overlay asks the frame which
 * element is under the pointer. Moves are sent live to the frame and saved as one step on release. Boards outside the window
 * are not mounted.
 */
export function Canvas(props: Props) {
  const { design, pageId, view, onView, boardSel, onBoardSel, elSel, onElSel, boxes, onBoxes, onAct, panHeld, onSize, editing, onEditing, onBusy } = props;
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [live, setLive] = useState<Live | null>(null);
  const [active, setActive] = useState<Drag | null>(null);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  useEffect(() => onBusy(active !== null), [active, onBusy]);
  const drag = useRef<Drag | null>(null);
  const liveRef = useRef<Live | null>(null);
  const links = useRef(new Map<string, FrameLink>());
  const frameEls = useRef(new Map<string, HTMLIFrameElement>());
  const pressed = useRef(0);
  /** Counts releases. A press whose answer arrives after its release must not start a drag that never ends. */
  const releases = useRef(0);
  /** The last press on a board, so a second press close to it in time and place is read as a double-click. */
  const lastPress = useRef<{ at: number; x: number; y: number; id: string } | null>(null);
  const onBoxesRef = useRef(onBoxes);
  useEffect(() => {
    onBoxesRef.current = onBoxes;
  }, [onBoxes]);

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

  // Each mounted frame gets one port. A frame that unmounts (it scrolled out of view) loses its port; one that comes back gets a new one.
  useEffect(() => {
    const root = box.current;
    if (!root) return;
    const present = new Set<string>();
    root.querySelectorAll<HTMLIFrameElement>('iframe[data-frame]').forEach((el) => {
      const id = el.dataset.frame!;
      present.add(id);
      if (frameEls.current.get(id) === el) return;
      links.current.get(id)?.dispose();
      frameEls.current.set(id, el);
      links.current.set(id, openFrameLink(el, (m) => {
        if (m.type === 'boxes') onBoxesRef.current(m.board, m.boxes);
      }));
    });
    for (const id of [...links.current.keys()]) {
      if (!present.has(id)) {
        links.current.get(id)?.dispose();
        links.current.delete(id);
        frameEls.current.delete(id);
      }
    }
  });

  // Development runs effects twice, so a cleanup must also forget the frames: otherwise the second run thinks they are still linked.
  useEffect(() => {
    const map = links.current;
    const frames = frameEls.current;
    return () => {
      for (const link of map.values()) link.dispose();
      map.clear();
      frames.clear();
    };
  }, []);

  /** The board's document, rebuilt only when the board or its tokens change, so its frame is not reloaded for other edits. */
  // Rebuilt only when the design changes, not during a drag, so a frame is reloaded only when its board really changed.
  const docOf = (board: Board) => documentFor(design, board);

  const boards = design.boards.filter((b) => b.page === pageId);
  const shown = visibleBoards(boards, view, size, MARGIN);
  const notes = design.notes.filter((n) => n.page === pageId);
  const chosen = boards.filter((b) => boardSel.includes(b.id));
  const singleBoard = chosen.length === 1 && !chosen[0]!.locked && !elSel ? chosen[0]! : null;
  const elBoard = elSel ? boards.find((b) => b.id === elSel.board) ?? null : null;
  const elRect = elBoard ? boardScreenRect(elBoard, view) : null;
  const singleEl = elBoard && elSel && elSel.ids.length === 1 ? elSel.ids[0]! : null;

  const startPan = (e: ReactPointerEvent) => {
    drag.current = { kind: 'pan', x: e.clientX, y: e.clientY, view };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  /** A press on empty canvas: a left drag draws a marquee; the middle button, or Space held, pans. */
  const onBackground = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button === 1 || panHeld) {
      startPan(e);
      return;
    }
    if (e.button !== 0) return;
    if (!e.shiftKey) {
      onBoardSel([], false);
      onElSel(null);
    }
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    drag.current = { kind: 'marquee', x0: x, y0: y, x1: x, y1: y };
    setMarquee({ x0: x, y0: y, x1: x, y1: y });
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  /** Selects the outermost elements a marquee touches, on the first board it reaches. */
  const finishMarquee = (d: Extract<Drag, { kind: 'marquee' }>) => {
    const a = screenToWorld(view, { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1) });
    const b = screenToWorld(view, { x: Math.max(d.x0, d.x1), y: Math.max(d.y0, d.y1) });
    if (b.x - a.x < 2 && b.y - a.y < 2) return;
    for (const board of boards) {
      const local = { x: a.x - board.x, y: a.y - board.y, w: b.x - a.x, h: b.y - a.y };
      const items = Object.entries(boxes[board.id] ?? {})
        .filter(([id]) => id !== board.root.id)
        .map(([id, r]) => ({ id, box: { x: r.x, y: r.y, w: r.w, h: r.h } }));
      const hits = outermostOfEach(board.root, marqueeHits(local, items, 'touched'));
      if (hits.length) {
        onBoardSel([], false);
        onElSel({ board: board.id, ids: hits });
        return;
      }
    }
  };

  /** A press on a board: ask the frame what is under the pointer, then select it and start the matching drag. */
  const onBoardDown = (e: ReactPointerEvent<HTMLDivElement>, board: Board) => {
    if (e.button !== 0 || panHeld) return;
    e.stopPropagation();
    const token = ++pressed.current;
    const r = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - r.left) / view.zoom;
    const py = (e.clientY - r.top) / view.zoom;
    const { clientX: x0, clientY: y0, shiftKey, altKey, metaKey } = e;
    const zoom = view.zoom;
    const now = performance.now();
    const prev = lastPress.current;
    const releasesAtPress = releases.current;
    const double = Boolean(prev && now - prev.at < 450 && Math.hypot(x0 - prev.x, y0 - prev.y) < 6 && prev.id === board.id);
    lastPress.current = { at: now, x: x0, y: y0, id: board.id };
    e.currentTarget.setPointerCapture(e.pointerId);
    // A press on a selected element starts its drag at once, so a quick drag is not lost while the frame answers.
    if (elSel?.board === board.id && !shiftKey && !metaKey) {
      const inside = elSel.ids.filter((id) => {
        const b = boxes[board.id]?.[id];
        return b && px >= b.x && py >= b.y && px <= b.x + b.w && py <= b.y + b.h;
      });
      const movable = inside.filter((id) => !findElement(board.root, id)?.locked);
      if (inside.length && movable.length && !double) {
        const start: Record<string, BoxReport> = {};
        for (const id of movable) {
          const b = boxes[board.id]?.[id];
          if (b) start[id] = b;
        }
        const parent = parentOf(board.root, elSel.ids[0]!);
        const layout = Boolean(parent && /flex|grid/.test(parent.style.display ?? '')) && !altKey;
        drag.current = { kind: 'elements', x: x0, y: y0, zoom, board: board.id, ids: movable, start, layout };
        setActive(drag.current);
        return;
      }
    }
    void links.current.get(board.id)?.hitTest(px, py).then((hit) => {
      if (pressed.current !== token) return;
      const stillDown = releases.current === releasesAtPress;
      const deepest = hit && hit !== board.root.id ? hit : null;
      // A click takes the outermost element; Cmd-click the deepest; a double-click one level in from the selection.
      const single = elSel?.board === board.id && elSel.ids.length === 1 ? elSel.ids[0]! : null;
      const picked = deepest === null ? null : metaKey ? deepest : double ? levelDown(board.root, single, deepest) : outermostOf(board.root, deepest);
      const element = picked ? findElement(board.root, picked) : null;
      if (element && double && element.id === deepest && isTextual(element)) {
        onElSel({ board: board.id, ids: [element.id] });
        onBoardSel([], false);
        onEditing({ board: board.id, id: element.id });
        return;
      }
      if (!element) {
        if (!shiftKey) onElSel(null);
        onBoardSel(shiftKey ? [...new Set([...boardSel, board.id])] : [board.id], shiftKey);
        if (board.locked || !stillDown) return;
        drag.current = { kind: 'boards', x: x0, y: y0, zoom, ids: shiftKey ? [...new Set([...boardSel, board.id])] : [board.id] };
        setActive(drag.current);
        return;
      }
      onBoardSel([], false);
      let ids: string[];
      if (shiftKey && elSel?.board === board.id) {
        ids = elSel.ids.includes(element.id) ? elSel.ids.filter((i) => i !== element.id) : [...elSel.ids, element.id];
      } else if (elSel?.board === board.id && elSel.ids.includes(element.id)) {
        ids = elSel.ids;
      } else {
        ids = [element.id];
      }
      if (!ids.length) return onElSel(null);
      onElSel({ board: board.id, ids });
      const movable = ids.filter((id) => !findElement(board.root, id)?.locked);
      if (!movable.length || !stillDown) return;
      const start: Record<string, BoxReport> = {};
      for (const id of movable) {
        const b = boxes[board.id]?.[id];
        if (b) start[id] = b;
      }
      const parent = parentOf(board.root, element.id);
      const layout = Boolean(parent && /flex|grid/.test(parent.style.display ?? '')) && !altKey;
      drag.current = { kind: 'elements', x: x0, y: y0, zoom, board: board.id, ids: movable, start, layout };
      setActive(drag.current);
    });
  };

  const onHandleDown = (e: ReactPointerEvent, boardId: string, id: string) => {
    e.stopPropagation();
    const start = boxes[boardId]?.[id];
    if (!start) return;
    drag.current = { kind: 'resize', x: e.clientX, y: e.clientY, zoom: view.zoom, board: boardId, id, start };
    liveRef.current = NO_LIVE;
    setLive(NO_LIVE);
    setActive(drag.current);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pan') {
      onView(panBy(d.view, { dx: e.clientX - d.x, dy: e.clientY - d.y }));
      return;
    }
    if (d.kind === 'marquee') {
      const r = box.current?.getBoundingClientRect();
      if (!r) return;
      d.x1 = e.clientX - r.left;
      d.y1 = e.clientY - r.top;
      setMarquee({ x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1 });
      return;
    }
    const dx = (e.clientX - d.x) / d.zoom;
    const dy = (e.clientY - d.y) / d.zoom;
    if (d.kind === 'resize') {
      const next: Live = { dx: 0, dy: 0, dw: dx, dh: dy, guides: [], gaps: [], insert: null };
      liveRef.current = next;
      setLive(next);
      const style = resizeStyle(d.start.w + dx, d.start.h + dy);
      links.current.get(d.board)?.send({ v: 1, type: 'set', id: d.id, style });
      return;
    }
    if (d.kind === 'boards') {
      const moving = design.boards.filter((b) => d.ids.includes(b.id));
      const others = boards.filter((b) => !d.ids.includes(b.id));
      const group = pageBounds(moving);
      if (!group) return;
      const raw = { x: group.x + dx, y: group.y + dy, w: group.w, h: group.h };
      const snapped = snapMove(raw, others, SNAP_PX / d.zoom);
      const next: Live = { dx: dx + snapped.dx, dy: dy + snapped.dy, dw: 0, dh: 0, guides: snapped.guides, gaps: gapsTo({ ...raw, x: raw.x + snapped.dx, y: raw.y + snapped.dy }, others), insert: null };
      liveRef.current = next;
      setLive(next);
      return;
    }
    // Elements: snap the selected group's box against the other elements of the board; move live in the frame.
    const boardObj = design.boards.find((b) => b.id === d.board);
    if (!boardObj) return;
    const starts = Object.values(d.start);
    if (!starts.length) return;
    const left = Math.min(...starts.map((s) => s.x));
    const top = Math.min(...starts.map((s) => s.y));
    const right = Math.max(...starts.map((s) => s.x + s.w));
    const bottom = Math.max(...starts.map((s) => s.y + s.h));
    const group = { x: left + dx, y: top + dy, w: right - left, h: bottom - top };
    const others = Object.entries(boxes[d.board] ?? {}).filter(([id]) => !d.ids.includes(id) && id !== boardObj.root.id).map(([, b]) => b);
    const snapped = d.layout ? { dx: 0, dy: 0, guides: [] as Guide[] } : snapMove(group, others, SNAP_PX / d.zoom);
    const ox = dx + snapped.dx;
    const oy = dy + snapped.dy;
    // In a row or column (without Alt) the element reorders: the outline follows the pointer and a line shows the landing place.
    let insert: InsertLine | null = null;
    if (d.layout && d.ids.length === 1) {
      const id = d.ids[0]!;
      const start = d.start[id];
      if (start) {
        const target = reorderTarget(boardObj.root, id, boxes[d.board] ?? {}, { x: start.x + start.w / 2 + ox, y: start.y + start.h / 2 + oy });
        insert = target?.line ?? null;
      }
    }
    const next: Live = { dx: ox, dy: oy, dw: 0, dh: 0, guides: snapped.guides, gaps: gapsTo({ ...group, x: group.x + snapped.dx, y: group.y + snapped.dy }, others), insert };
    liveRef.current = next;
    setLive(next);
    if (!d.layout) {
      for (const id of d.ids) {
        const el = findElement(boardObj.root, id);
        if (!el) continue;
        links.current.get(d.board)?.send({ v: 1, type: 'set', id, style: moveStyle(el.style, ox, oy) });
      }
    }
  };

  const onUp = () => {
    releases.current += 1;
    const d = drag.current;
    const l = liveRef.current;
    drag.current = null;
    liveRef.current = null;
    setLive(null);
    setActive(null);
    if (d?.kind === 'marquee') {
      setMarquee(null);
      finishMarquee(d);
      return;
    }
    if (!d || d.kind === 'pan' || !l) return;
    if (d.kind === 'boards') {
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
    const boardObj = design.boards.find((b) => b.id === d.board && (d.kind !== 'resize' || b.id === d.board));
    if (!boardObj) return;
    if (d.kind === 'resize') {
      const style = resizeStyle(d.start.w + l.dw, d.start.h + l.dh);
      onAct([{ op: 'style', board: d.board, id: d.id, set: style }], 'Resized an element');
      return;
    }
    // Elements. A move inside a row, column or grid reorders instead of moving the element out of its place.
    if (Math.abs(l.dx) < 0.5 && Math.abs(l.dy) < 0.5) {
      for (const id of d.ids) links.current.get(d.board)?.send({ v: 1, type: 'set', id, style: { transform: '' } });
      return;
    }
    const ops: DesignOp[] = [];
    if (d.layout && d.ids.length === 1) {
      const id = d.ids[0]!;
      const start = d.start[id];
      if (start) {
        const target = reorderTarget(boardObj.root, id, boxes[d.board] ?? {}, { x: start.x + start.w / 2 + l.dx, y: start.y + start.h / 2 + l.dy });
        if (target) ops.push({ op: 'move', board: d.board, id, at: { parent: target.parentId, index: target.index } });
      }
    } else {
      for (const id of d.ids) {
        const el = findElement(boardObj.root, id);
        if (!el) continue;
        ops.push({ op: 'style', board: d.board, id, set: moveStyle(el.style, Math.round(l.dx), Math.round(l.dy)) });
      }
    }
    if (ops.length) onAct(ops, ops.length === 1 && ops[0]!.op === 'move' ? 'Reordered an element' : ops.length === 1 ? 'Moved an element' : `Moved ${ops.length} elements`);
  };

  useEffect(() => {
    const up = () => onUp();
    window.addEventListener('pointerup', up);
    return () => window.removeEventListener('pointerup', up);
  });

  const editingEl = editing ? findElement(design.boards.find((b) => b.id === editing.board)?.root ?? { id: '', tag: 'div', style: {}, children: [] }, editing.id) : null;
  const editingBoard = editing ? design.boards.find((b) => b.id === editing.board) : null;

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
        const boardMove = live && active?.kind === 'boards' && active.ids.includes(board.id) ? live : null;
        const shownBoard = { ...board, x: board.x + (boardMove?.dx ?? 0), y: board.y + (boardMove?.dy ?? 0) };
        const r = boardScreenRect(shownBoard, view);
        const isSelected = boardSel.includes(board.id);
        return (
          <div key={board.id} data-board={board.id} className="absolute" style={{ left: r.x, top: r.y, width: r.w, height: r.h }}>
            <div className="absolute -top-6 left-0 whitespace-nowrap text-xs text-ink-400" aria-hidden>{board.name}{board.locked ? ' · locked' : ''}</div>
            <iframe
              data-frame={board.id}
              title={board.name}
              sandbox="allow-scripts"
              srcDoc={docOf(board)}
              tabIndex={-1}
              className="pointer-events-none absolute left-0 top-0 origin-top-left border-0 bg-white"
              style={{ width: board.w, height: board.h, transform: `scale(${view.zoom})`, boxShadow: "0 0 0 1px rgba(120, 120, 130, 0.55)" }}
            />
            <div
              role="button"
              tabIndex={0}
              aria-label={`Board ${board.name}`}
              aria-pressed={isSelected}
              onPointerDown={(e) => onBoardDown(e, board)}
              className={`absolute inset-0 ${isSelected ? 'outline outline-2 -outline-offset-2 outline-accent' : 'hover:outline hover:outline-1 hover:-outline-offset-1 hover:outline-ink-500'}`}
            />
            {singleBoard && singleBoard.id === board.id ? (
              <div
                role="slider"
                aria-label={`Resize ${board.name}`}
                aria-valuenow={Math.round(board.w)}
                aria-valuetext={`${Math.round(board.w)} by ${Math.round(board.h)}`}
                tabIndex={0}
                className="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-sm border border-accent bg-ink-950"
              />
            ) : null}
          </div>
        );
      })}
      {elBoard && elSel && elRect ? (
          <div data-element-layer={elBoard.id} className="pointer-events-none absolute" style={{ left: elRect.x, top: elRect.y, width: elRect.w, height: elRect.h }}>
            {live?.insert ? (
              <div data-insertion className="absolute bg-accent" style={{ left: live.insert.x * view.zoom, top: live.insert.y * view.zoom, width: Math.max(2, live.insert.w * view.zoom), height: Math.max(2, live.insert.h * view.zoom) }} />
            ) : null}
            {elSel.ids.length > 1 ? <GroupOutline boxes={boxes[elBoard.id] ?? {}} ids={elSel.ids} zoom={view.zoom} offset={live && active?.kind === 'elements' && active.board === elBoard.id ? { x: live.dx, y: live.dy } : { x: 0, y: 0 }} /> : null}
            {elSel.ids.map((id) => {
              const b = boxes[elBoard.id]?.[id];
              if (!b) return null;
              const offset = live && active?.kind === 'elements' && active.board === elBoard.id && elSel.ids.includes(id) ? { x: live.dx, y: live.dy } : { x: 0, y: 0 };
              const grow = live && active?.kind === 'resize' && active.id === id ? { w: live.dw, h: live.dh } : { w: 0, h: 0 };
              const handle = singleEl === id && !findElement(elBoard.root, id)?.locked;
              return (
                <div key={id} data-element={id} className="pointer-events-none absolute outline outline-1 outline-accent" style={{ left: (b.x + offset.x) * view.zoom, top: (b.y + offset.y) * view.zoom, width: (b.w + grow.w) * view.zoom, height: (b.h + grow.h) * view.zoom }}>
                  {handle ? (
                    <div
                      role="slider"
                      aria-label="Resize element"
                      aria-valuenow={Math.round(b.w + grow.w)}
                      aria-valuetext={`${Math.round(b.w + grow.w)} by ${Math.round(b.h + grow.h)}`}
                      tabIndex={0}
                      onPointerDown={(e) => onHandleDown(e, elBoard.id, id)}
                      className="pointer-events-auto absolute -bottom-1.5 -right-1.5 z-10 h-3 w-3 cursor-nwse-resize rounded-sm border border-accent bg-ink-950"
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
      ) : null}
      {marquee ? (
        <div data-marquee className="pointer-events-none absolute border border-accent" style={{ left: Math.min(marquee.x0, marquee.x1), top: Math.min(marquee.y0, marquee.y1), width: Math.abs(marquee.x1 - marquee.x0), height: Math.abs(marquee.y1 - marquee.y0), background: 'color-mix(in srgb, var(--accent) 12%, transparent)' }} />
      ) : null}
      {live?.guides.map((g, i) => <GuideLine key={`${g.axis}-${i}`} guide={g} view={view} />)}
      {live?.gaps.map((g) => <GapLabel key={g.side} gap={g} />)}
      {editingEl && editingBoard && editing && boxes[editingBoard.id]?.[editing.id] ? (
        <TextEditor
          key={`${editing.board}-${editing.id}`}
          text={textOf(editingEl)}
          at={worldToScreen(view, { x: editingBoard.x + boxes[editingBoard.id]![editing.id]!.x, y: editingBoard.y + boxes[editingBoard.id]![editing.id]!.y })}
          size={{ w: boxes[editingBoard.id]![editing.id]!.w * view.zoom, h: boxes[editingBoard.id]![editing.id]!.h * view.zoom }}
          onCommit={(text) => {
            onEditing(null);
            if (text !== textOf(editingEl)) onAct([{ op: 'text', board: editingBoard.id, id: editing.id, text }], 'Edited the words');
          }}
          onCancel={() => onEditing(null)}
        />
      ) : null}
      {notes.map((note) => (
        <NoteView key={note.id} note={note} view={view} />
      ))}
      {boards.length === 0 ? <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-ink-400">This page has no boards yet.</p> : null}
    </div>
  );
}

/** A dashed outline round a multi-selection, drawn from the union of the members' boxes (board pixels, plus any drag offset). */
function GroupOutline({ boxes, ids, zoom, offset }: { boxes: Record<string, BoxReport>; ids: string[]; zoom: number; offset: { x: number; y: number } }) {
  const rects = ids.map((id) => boxes[id]).filter((b): b is BoxReport => Boolean(b));
  if (!rects.length) return null;
  const left = Math.min(...rects.map((r) => r.x)) + offset.x;
  const top = Math.min(...rects.map((r) => r.y)) + offset.y;
  const right = Math.max(...rects.map((r) => r.x + r.w)) + offset.x;
  const bottom = Math.max(...rects.map((r) => r.y + r.h)) + offset.y;
  return <div data-group-outline className="pointer-events-none absolute border border-dashed border-accent" style={{ left: left * zoom - 3, top: top * zoom - 3, width: (right - left) * zoom + 6, height: (bottom - top) * zoom + 6 }} />;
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
    <div data-note={note.id} className="absolute origin-top-left overflow-hidden rounded-md bg-yellow-200 p-2 text-sm text-ink-950 shadow" style={{ left: at.x, top: at.y, width: note.w, height: note.h, transform: `scale(${view.zoom})` }}>
      {note.text}
    </div>
  );
}
