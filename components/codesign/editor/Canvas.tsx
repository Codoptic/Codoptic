'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Board, CanvasNote, Design, DesignElement, DesignOp } from '@/lib/codesign/types';
import type { BoxReport } from '@/lib/codesign/preview';
import { boardSrcdoc } from '../canvas/boardSrcdoc';
import { assetDataUrls } from '../present/presentAssets';
import { bundledFacesFor } from '@/lib/codesign/fonts';
import { boardScreenRect, pageBounds, visibleBoards } from '../canvas/visible';
import { gapCentre, snapAll, type Gap, type Guide } from '../canvas/snap';
import { panBy, worldToScreen, wheelToView, type View } from '../canvas/viewport';
import { insertionLine, type InsertLine } from '../canvas/insertion';
import { dragShift, gapLabelAt, inFlow } from '../canvas/dragShift';
import { dropTarget, type Container, type Drop } from '../canvas/drop';
import { openFrameLink, type FrameLink } from './framePort';
import { cloneElement, findElement, isTextual, moveStyle, parentOf, resizeStyle, textOf } from './elements';
import { newRequestId } from '../client/planChange';
import { ancestorsOf, levelDown, marqueeHits, outermostOf, outermostOfEach, toggleSelection } from '../canvas/selection';
import { screenToWorld } from '../canvas/viewport';
import { handleCursor, keepsRatioByDefault, resizeRect, scaleInGroup, type Handle, type Rect } from '../canvas/resize';
import { TextEditor } from './TextEditor';
import { TEXT_STANDIN } from './insertElement';
import type { PendingText } from './pendingText';
import { editingLook } from './textEditLook';

const MARGIN = 240;
/** The margin a board keeps from its edge, as a snap line. */
const BOARD_MARGIN = 24;

/** The eight handles, by where they sit on the box (0 left or top, 0.5 middle, 1 right or bottom). */
const HANDLES: Array<{ handle: Handle; x: number; y: number; label: string }> = [
  { handle: 'nw', x: 0, y: 0, label: 'top left' },
  { handle: 'n', x: 0.5, y: 0, label: 'top' },
  { handle: 'ne', x: 1, y: 0, label: 'top right' },
  { handle: 'e', x: 1, y: 0.5, label: 'right' },
  { handle: 'se', x: 1, y: 1, label: 'bottom right' },
  { handle: 's', x: 0.5, y: 1, label: 'bottom' },
  { handle: 'sw', x: 0, y: 1, label: 'bottom left' },
  { handle: 'w', x: 0, y: 0.5, label: 'left' },
];

/** Each board's document, kept while the board and the tokens are the same objects, so a frame reloads only when its board changes. */
const documents = new WeakMap<Board, { tokens: unknown; pictures: unknown; html: string }>();
function documentFor(design: Design, board: Board, pictures: Record<string, string>): string {
  const hit = documents.get(board);
  if (hit && hit.tokens === design.tokens && hit.pictures === pictures) return hit.html;
  const html = boardSrcdoc(design, board.id, pictures);
  documents.set(board, { tokens: design.tokens, pictures, html });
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
  editing: { board: string; id: string; caret?: number } | null;
  onEditing: (edit: { board: string; id: string; caret?: number } | null) => void;
  /** Told when a drag starts and ends, so other people's changes wait for it. */
  onBusy: (busy: boolean) => void;
  /** A text box open for its first words, if any. `onPendingText` gets the words, or null when the box is closed with nothing to keep. */
  pendingText?: PendingText | null;
  onPendingText?: (text: string | null) => void;
  /** A double-click on an empty place of a board: starts a text box there, at the point. */
  onTextAt?: (board: string, at: { x: number; y: number }) => void;
}

/** A pointer press that is still being decided: the board, and where it started. */
type Drag =
  | { kind: 'pan'; x: number; y: number; view: View }
  | { kind: 'boards'; x: number; y: number; zoom: number; ids: string[] }
  | { kind: 'elements'; x: number; y: number; zoom: number; board: string; ids: string[]; start: Record<string, BoxReport>; layout: boolean; copy: boolean }
  | { kind: 'resize'; x: number; y: number; zoom: number; board: string; ids: string[]; start: Record<string, BoxReport>; group: Rect; handle: Handle; ratioDefault: boolean; styles: Record<string, DesignElement['style']>; free: Record<string, boolean> }
  /** A drag from empty canvas: the rectangle is in canvas pixels, from where it started to where it is now. */
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number };

/** A resize in progress: each element's new box, the group's, and the style each one is saved with. */
interface ResizeLive { rects: Record<string, Rect>; group: Rect; styles: Record<string, Record<string, string>> }
interface Live { dx: number; dy: number; dw: number; dh: number; guides: Guide[]; gaps: Gap[]; /** The moved box after snapping, in board pixels: each gap label sits in its own gap. */ box?: Rect; insert: InsertLine | null; resize?: ResizeLive }
const NO_LIVE: Live = { dx: 0, dy: 0, dw: 0, dh: 0, guides: [], gaps: [], insert: null };

/** The smallest rectangle that holds every box. */
function unionOf(list: Rect[]): Rect {
  const left = Math.min(...list.map((r) => r.x));
  const top = Math.min(...list.map((r) => r.y));
  const right = Math.max(...list.map((r) => r.x + r.w));
  const bottom = Math.max(...list.map((r) => r.y + r.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/**
 * Where a dragged element lands when its pointer is over any row, column or grid of the board (not the element itself or what
 * it holds). The innermost container under the pointer wins; the line shows the place among its children.
 */
function dropFor(root: DesignElement, dragged: string, boxes: Record<string, BoxReport>, pointer: { x: number; y: number }): Drop | null {
  const excluded = new Set<string>();
  const mark = (el: DesignElement) => {
    excluded.add(el.id);
    for (const c of el.children) if ('tag' in c) mark(c);
  };
  const self = findElement(root, dragged);
  if (self) mark(self);
  const containers: Container[] = [];
  const walk = (el: DesignElement) => {
    if (excluded.has(el.id)) return;
    const b = boxes[el.id];
    if (b && /flex|grid/.test(el.style.display ?? '')) {
      const children = el.children
        .filter((c): c is DesignElement => 'tag' in c && !excluded.has(c.id) && Boolean(boxes[c.id]))
        .map((c) => ({ id: c.id, x: boxes[c.id]!.x, y: boxes[c.id]!.y, w: boxes[c.id]!.w, h: boxes[c.id]!.h }));
      containers.push({ id: el.id, x: b.x, y: b.y, w: b.w, h: b.h, horizontal: !/column/.test(el.style['flex-direction'] ?? ''), children });
    }
    for (const c of el.children) if ('tag' in c) walk(c);
  };
  walk(root);
  return dropTarget(pointer, containers);
}

/**
 * The endless canvas. Each board is a sandboxed frame with pointer events off; a press on its overlay asks the frame which
 * element is under the pointer. Moves are sent live to the frame and saved as one step on release. Boards outside the window
 * are not mounted.
 */
export function Canvas(props: Props) {
  const { design, pageId, view, onView, boardSel, onBoardSel, elSel, onElSel, boxes, onBoxes, onAct, panHeld, onSize, editing, onEditing, onBusy, pendingText, onPendingText, onTextAt } = props;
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
  /** The selection as the last press answered it. A double-click reads this, since the frame may still be answering the first press. */
  const picked = useRef<{ board: string; ids: string[] } | null>(null);
  /** The deepest element each press reported, even a press that a newer one has overtaken: a double-click starts from it. */
  const lastHit = useRef<{ board: string; hit: string | null } | null>(null);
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
  // The pictures of the design as data addresses, read once per set of pictures, so a board shows them.
  const [pictures, setPictures] = useState<Record<string, string>>({});
  // The bundled fonts the design uses are part of the set, so a change of family or weight reads the fonts it now needs.
  const pictureSet = useMemo(() => [...Object.keys(design.assets).sort(), ...bundledFacesFor(design).map((face) => face.id)].join(','), [design]);
  useEffect(() => {
    let live = true;
    if (!pictureSet) return;
    void assetDataUrls(design.id, design).then((found) => {
      if (live) setPictures(found);
    });
    return () => {
      live = false;
    };
    // Reads the pictures when the set of them changes, not on every edit (the design object changes with each one).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design.id, pictureSet]);
  const docOf = (board: Board) => documentFor(design, board, pictures);

  const boards = design.boards.filter((b) => b.page === pageId);
  const shown = visibleBoards(boards, view, size, MARGIN);
  const notes = design.notes.filter((n) => n.page === pageId);
  const chosen = boards.filter((b) => boardSel.includes(b.id));
  const singleBoard = chosen.length === 1 && !chosen[0]!.locked && !elSel ? chosen[0]! : null;
  const elBoard = elSel ? boards.find((b) => b.id === elSel.board) ?? null : null;
  const elRect = elBoard ? boardScreenRect(elBoard, view) : null;
  // The box the handles and the outline sit on: the group of the unlocked selected elements, moving with a drag and set by a resize.
  const selOffset = elBoard && elSel ? dragShift(active, live, elBoard.id) : { x: 0, y: 0 };
  const handleRect: Rect | null = (() => {
    if (!elBoard || !elSel) return null;
    if (live?.resize) return live.resize.group;
    const rs: Rect[] = [];
    for (const id of elSel.ids) {
      const b = boxes[elBoard.id]?.[id];
      const el = findElement(elBoard.root, id);
      if (!b || !el || el.locked) continue;
      rs.push({ x: b.x + selOffset.x, y: b.y + selOffset.y, w: b.w, h: b.h });
    }
    return rs.length ? unionOf(rs) : null;
  })();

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
      picked.current = null;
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
        const first = elSel.ids[0]!;
        const layout = inFlow(parentOf(board.root, first), findElement(board.root, first)) && !metaKey;
        drag.current = { kind: 'elements', x: x0, y: y0, zoom, board: board.id, ids: movable, start, layout, copy: altKey };
        setActive(drag.current);
        return;
      }
    }
    void links.current.get(board.id)?.hitTest(px, py).then((hit) => {
      const prevHit = lastHit.current;
      lastHit.current = { board: board.id, hit };
      if (pressed.current !== token) return;
      const stillDown = releases.current === releasesAtPress;
      const deepest = hit && hit !== board.root.id ? hit : null;
      // A click takes the outermost element; Cmd-click the deepest; a double-click one level in from the selection.
      // The base for a double-click: the selection when it is on the way to the hit, else the outermost element of the previous press.
      const path = prevHit?.board === board.id && prevHit.hit ? ancestorsOf(board.root, prevHit.hit) : null;
      const pickedId = picked.current?.board === board.id && picked.current.ids.length === 1 ? picked.current.ids[0]! : null;
      const base = pickedId && path?.includes(pickedId) ? pickedId : path && path.length >= 2 ? path[1]! : null;
      const target = deepest === null ? null : metaKey ? deepest : double ? levelDown(board.root, base, deepest) : outermostOf(board.root, deepest);
      const element = target ? findElement(board.root, target) : null;
      if (element && double && element.id === deepest && isTextual(element)) {
        picked.current = { board: board.id, ids: [element.id] };
        onElSel({ board: board.id, ids: [element.id] });
        onBoardSel([], false);
        // The caret goes where the double-click was: the frame answers with the character under the point, else the end of the words.
        const at = { board: board.id, id: element.id };
        void links.current.get(board.id)?.caretAt(element.id, px, py).then((caret) => onEditing({ ...at, caret: caret ?? undefined }));
        if (!links.current.get(board.id)) onEditing(at);
        return;
      }
      // A double-click on an empty place starts a text box there, rather than doing nothing.
      if (!element && double && !metaKey && !shiftKey && onTextAt) {
        picked.current = null;
        onElSel(null);
        onBoardSel([], false);
        onTextAt(board.id, { x: px, y: py });
        return;
      }
      if (!element) {
        picked.current = null;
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
      picked.current = { board: board.id, ids };
      onElSel({ board: board.id, ids });
      const movable = ids.filter((id) => !findElement(board.root, id)?.locked);
      if (!movable.length || !stillDown) return;
      const start: Record<string, BoxReport> = {};
      for (const id of movable) {
        const b = boxes[board.id]?.[id];
        if (b) start[id] = b;
      }
      const layout = inFlow(parentOf(board.root, element.id), findElement(board.root, element.id)) && !metaKey;
      drag.current = { kind: 'elements', x: x0, y: y0, zoom, board: board.id, ids: movable, start, layout, copy: altKey };
      setActive(drag.current);
    });
  };

  /** A press on one of the eight handles: every unlocked element of the selection resizes together, as one group. */
  const onHandleDown = (e: ReactPointerEvent, boardId: string, handle: Handle) => {
    e.stopPropagation();
    const boardObj = design.boards.find((b) => b.id === boardId);
    if (!boardObj || !elSel || elSel.board !== boardId) return;
    const start: Record<string, BoxReport> = {};
    const styles: Record<string, DesignElement['style']> = {};
    const free: Record<string, boolean> = {};
    for (const id of elSel.ids) {
      const el = findElement(boardObj.root, id);
      const b = boxes[boardId]?.[id];
      if (!el || !b || el.locked) continue;
      start[id] = b;
      styles[id] = el.style;
      const parent = parentOf(boardObj.root, id);
      free[id] = !(parent && /flex|grid/.test(parent.style.display ?? ''));
    }
    const boxesNow = Object.values(start);
    if (!boxesNow.length) return;
    const group = unionOf(boxesNow);
    const only = Object.keys(start).length === 1 ? findElement(boardObj.root, Object.keys(start)[0]!) : null;
    drag.current = { kind: 'resize', x: e.clientX, y: e.clientY, zoom: view.zoom, board: boardId, ids: Object.keys(start), start, group, handle, ratioDefault: Boolean(only && keepsRatioByDefault(only)), styles, free };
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
      // Shift keeps the proportion and Option grows from the centre, read on every move so a key pressed mid-drag takes effect.
      const group = resizeRect(d.group, d.handle, { dx, dy }, { keepRatio: e.shiftKey || d.ratioDefault, fromCentre: e.altKey });
      const rects: Record<string, Rect> = {};
      const styles: Record<string, Record<string, string>> = {};
      for (const id of d.ids) {
        const from = d.start[id]!;
        const m = scaleInGroup(d.group, group, from);
        rects[id] = m;
        // A row or column keeps its place: only the size changes. A free element also moves with the edge it drags.
        const moved = d.free[id] ? moveStyle(d.styles[id] ?? {}, Math.round(m.x - from.x), Math.round(m.y - from.y)) : {};
        styles[id] = { ...resizeStyle(m.w, m.h), ...moved };
        links.current.get(d.board)?.send({ v: 1, type: 'set', id, style: styles[id] });
      }
      const next: Live = { dx: 0, dy: 0, dw: 0, dh: 0, guides: [], gaps: [], insert: null, resize: { rects, group, styles } };
      liveRef.current = next;
      setLive(next);
      return;
    }
    if (d.kind === 'boards') {
      const moving = design.boards.filter((b) => d.ids.includes(b.id));
      const others = boards.filter((b) => !d.ids.includes(b.id));
      const group = pageBounds(moving);
      if (!group) return;
      const raw = { x: group.x + dx, y: group.y + dy, w: group.w, h: group.h };
      const snapped = snapAll(raw, others, SNAP_PX / d.zoom);
      const next: Live = { dx: dx + snapped.dx, dy: dy + snapped.dy, dw: 0, dh: 0, guides: snapped.guides, gaps: snapped.gaps ?? [], box: { x: raw.x + snapped.dx, y: raw.y + snapped.dy, w: raw.w, h: raw.h }, insert: null };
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
    // The board's edges, its margin and centre are snap lines too. Ctrl (held) turns snapping off.
    const frame: Rect[] = [{ x: 0, y: 0, w: boardObj.w, h: boardObj.h }, { x: BOARD_MARGIN, y: BOARD_MARGIN, w: boardObj.w - 2 * BOARD_MARGIN, h: boardObj.h - 2 * BOARD_MARGIN }];
    const snapped = d.layout || e.ctrlKey ? { dx: 0, dy: 0, guides: [] as Guide[], gaps: [] as Gap[] } : snapAll(group, [...others, ...frame], SNAP_PX / d.zoom);
    const ox = dx + snapped.dx;
    const oy = dy + snapped.dy;
    // In a row or column (without Alt) the element reorders: the outline follows the pointer and a line shows the landing place.
    let insert: InsertLine | null = null;
    if (d.layout && d.ids.length === 1) {
      const id = d.ids[0]!;
      const start = d.start[id];
      if (start) {
        const target = dropFor(boardObj.root, id, boxes[d.board] ?? {}, { x: start.x + start.w / 2 + ox, y: start.y + start.h / 2 + oy });
        insert = target?.line ?? null;
      }
    }
    const next: Live = { dx: ox, dy: oy, dw: 0, dh: 0, guides: snapped.guides, gaps: snapped.gaps ?? [], box: { x: group.x + snapped.dx, y: group.y + snapped.dy, w: group.w, h: group.h }, insert };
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
      if (!l.resize) return;
      const ops: DesignOp[] = d.ids.map((id) => ({ op: 'style', board: d.board, id, set: l.resize!.styles[id] ?? {} }));
      if (ops.length) onAct(ops, ops.length === 1 ? 'Resized an element' : `Resized ${ops.length} elements`);
      return;
    }
    // Elements. A move inside a row, column or grid reorders instead of moving the element out of its place.
    if (Math.abs(l.dx) < 0.5 && Math.abs(l.dy) < 0.5) {
      for (const id of d.ids) links.current.get(d.board)?.send({ v: 1, type: 'set', id, style: { transform: '' } });
      return;
    }
    const ops: DesignOp[] = [];
    // Option (copy) leaves the original where it was and places a copy where the drop lands.
    if (d.copy) {
      const copies: DesignOp[] = [];
      for (const id of d.ids) {
        const el = findElement(boardObj.root, id);
        if (!el) continue;
        const copy = cloneElement(el, () => newRequestId().slice(0, 12));
        if (d.layout && d.ids.length === 1) {
          const start = d.start[id];
          const target = start ? dropFor(boardObj.root, id, boxes[d.board] ?? {}, { x: start.x + start.w / 2 + l.dx, y: start.y + start.h / 2 + l.dy }) : null;
          if (target) copies.push({ op: 'insert', board: d.board, at: { parent: target.parentId, index: target.index }, element: copy });
        } else {
          const parent = parentOf(boardObj.root, id);
          if (!parent) continue;
          copy.style = { ...copy.style, ...moveStyle(el.style, Math.round(l.dx), Math.round(l.dy)) };
          copies.push({ op: 'insert', board: d.board, at: { parent: parent.id, index: parent.children.indexOf(el) + 1 }, element: copy });
        }
      }
      if (copies.length) onAct(copies, copies.length === 1 ? 'Duplicated an element' : `Duplicated ${copies.length} elements`);
      return;
    }
    if (d.layout && d.ids.length === 1) {
      const id = d.ids[0]!;
      const start = d.start[id];
      if (start) {
        const target = dropFor(boardObj.root, id, boxes[d.board] ?? {}, { x: start.x + start.w / 2 + l.dx, y: start.y + start.h / 2 + l.dy });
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
      className={`relative min-h-0 flex-1 touch-none overflow-hidden ${panHeld ? 'cursor-grab' : ''}`}
      style={{ backgroundColor: 'var(--canvas-bg)', backgroundImage: 'radial-gradient(circle, var(--canvas-dot) 1px, transparent 1px)', backgroundSize: `${24 * view.zoom}px ${24 * view.zoom}px`, backgroundPosition: `${-view.x * view.zoom}px ${-view.y * view.zoom}px` }}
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
              style={{ width: board.w, height: board.h, transform: `scale(${view.zoom})`, boxShadow: 'var(--board-edge)' }}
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
                className="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-sm border border-accent bg-white"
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
            {elSel.ids.map((id) => {
              const b = boxes[elBoard.id]?.[id];
              if (!b) return null;
              const offset = elSel.ids.includes(id) ? dragShift(active, live, elBoard.id) : { x: 0, y: 0 };
              const r = live?.resize?.rects[id] ?? { x: b.x + offset.x, y: b.y + offset.y, w: b.w, h: b.h };
              return <div key={id} data-element={id} className="pointer-events-none absolute outline outline-1 outline-accent" style={{ left: r.x * view.zoom, top: r.y * view.zoom, width: r.w * view.zoom, height: r.h * view.zoom }} />;
            })}
            {handleRect && !editing ? (
              <>
                {elSel.ids.length > 1 ? <GroupOutline rect={handleRect} zoom={view.zoom} /> : null}
                {HANDLES.map((h) => (
                  <div
                    key={h.handle}
                    role="slider"
                    aria-label={`Resize element from the ${h.label}`}
                    aria-valuenow={Math.round(handleRect.w)}
                    aria-valuetext={`${Math.round(handleRect.w)} by ${Math.round(handleRect.h)}`}
                    tabIndex={0}
                    onPointerDown={(e) => onHandleDown(e, elBoard.id, h.handle)}
                    className="pointer-events-auto absolute z-10 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-sm border border-accent bg-white"
                    style={{ left: (handleRect.x + handleRect.w * h.x) * view.zoom, top: (handleRect.y + handleRect.h * h.y) * view.zoom, cursor: handleCursor(h.handle) }}
                  />
                ))}
                {live?.resize ? (
                  <div data-size-label className="pointer-events-none absolute whitespace-nowrap rounded bg-accent px-1 text-[11px] leading-4 text-ink-950 tabular-nums" style={{ left: (handleRect.x + handleRect.w) * view.zoom + 8, top: (handleRect.y + handleRect.h) * view.zoom + 8 }}>
                    {Math.round(handleRect.w)} × {Math.round(handleRect.h)}
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
      ) : null}
      {marquee ? (
        <div data-marquee className="pointer-events-none absolute border border-accent" style={{ left: Math.min(marquee.x0, marquee.x1), top: Math.min(marquee.y0, marquee.y1), width: Math.abs(marquee.x1 - marquee.x0), height: Math.abs(marquee.y1 - marquee.y0), background: 'color-mix(in srgb, var(--accent) 12%, transparent)' }} />
      ) : null}
      {live?.guides.map((g, i) => <GuideLine key={`${g.axis}-${i}`} guide={g} view={view} />)}
      {live?.box ? live.gaps.map((g) => <GapLabel key={g.side} gap={g} box={live.box!} view={view} />) : null}
      {editingEl && editingBoard && editing && boxes[editingBoard.id]?.[editing.id] ? (
        <TextEditor
          key={`${editing.board}-${editing.id}`}
          text={textOf(editingEl)}
          caret={editing.caret}
          look={editingLook(editingEl, boxes[editingBoard.id]![editing.id]!, view.zoom)}
          at={worldToScreen(view, { x: editingBoard.x + boxes[editingBoard.id]![editing.id]!.x, y: editingBoard.y + boxes[editingBoard.id]![editing.id]!.y })}
          size={{ w: boxes[editingBoard.id]![editing.id]!.w * view.zoom, h: boxes[editingBoard.id]![editing.id]!.h * view.zoom }}
          onCommit={(text) => {
            onEditing(null);
            if (text !== textOf(editingEl)) onAct([{ op: 'text', board: editingBoard.id, id: editing.id, text }], 'Edited the words');
          }}
          onCancel={() => onEditing(null)}
        />
      ) : null}
      {pendingText && !editing && design.boards.some((b) => b.id === pendingText.board) ? (() => {
        const pb = design.boards.find((b) => b.id === pendingText.board)!;
        return (
          <TextEditor
            key={`new-${pendingText.id}`}
            text={TEXT_STANDIN}
            selectAll
            look={editingLook(pendingText.el, { colour: 'var(--colour-ink)', font: 'var(--font-sans)' }, view.zoom)}
            at={worldToScreen(view, { x: pb.x + pendingText.at.x, y: pb.y + pendingText.at.y })}
            size={{ w: pendingText.size.w * view.zoom, h: pendingText.size.h * view.zoom }}
            onCommit={(text) => onPendingText?.(text)}
            onCancel={() => onPendingText?.(null)}
          />
        );
      })() : null}
      {notes.map((note) => (
        <NoteView key={note.id} note={note} view={view} />
      ))}
      {boards.length === 0 ? <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-ink-400">This page has no boards yet.</p> : null}
    </div>
  );
}

/** A dashed outline round a multi-selection, drawn round its group rectangle (board pixels). */
function GroupOutline({ rect, zoom }: { rect: Rect; zoom: number }) {
  return <div data-group-outline className="pointer-events-none absolute border border-dashed border-accent" style={{ left: rect.x * zoom - 3, top: rect.y * zoom - 3, width: rect.w * zoom + 6, height: rect.h * zoom + 6 }} />;
}

function GuideLine({ guide, view }: { guide: Guide; view: View }) {
  if (guide.axis === 'x') {
    const at = worldToScreen(view, { x: guide.at, y: guide.from });
    const end = worldToScreen(view, { x: guide.at, y: guide.to });
    return <div aria-hidden data-guide className="pointer-events-none absolute w-px bg-accent" style={{ left: at.x, top: at.y, height: end.y - at.y }} />;
  }
  const at = worldToScreen(view, { x: guide.from, y: guide.at });
  const end = worldToScreen(view, { x: guide.to, y: guide.at });
  return <div aria-hidden data-guide className="pointer-events-none absolute h-px bg-accent" style={{ left: at.x, top: at.y, width: end.x - at.x }} />;
}

const GAP_WORDS: Record<Gap['side'], string> = { left: 'to the left', right: 'to the right', above: 'above', below: 'below' };

/** A distance label: the number only, inside the gap it measures when it fits, else just beside the gap. The words are for screen readers. */
function GapLabel({ gap, box, view }: { gap: Gap; box: Rect; view: View }) {
  const centre = worldToScreen(view, gapCentre(box, gap));
  const at = gapLabelAt(centre, gap.side, gap.px, view.zoom);
  return (
    <div aria-label={`${Math.round(gap.px)} px ${GAP_WORDS[gap.side]}`} className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded bg-accent px-1 text-[11px] leading-4 text-ink-950" style={{ left: at.x, top: at.y }}>
      {Math.round(gap.px)}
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
