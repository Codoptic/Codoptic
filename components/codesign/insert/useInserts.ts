'use client';

import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import type { Board, Design, DesignElement, DesignOp } from '@/lib/codesign/types';
import { newRequestId } from '../client/planChange';
import { boardInView, chartSizeFor, clearSpot, iconSizeFor, placeAt, tableSizeFor, textSizeFor, visibleSpot, type Box } from '../editor/insertScale';
import { iconElement } from './icons';
import { CHART_DRAWN_WIDTH, chartElement, sampleChart, type ChartKind } from './chart';
import { tableElement } from './table';
import { altFromName, checkPictureFile, pictureElement, pictureSize, targetBoard } from './picture';
import { naturalSize, newAssetId, sendPicture } from './pictureUpload';
import { screenToWorld, type View } from '../canvas/viewport';

/** The part of the view, in board coordinates, and its centre. */
function viewRectOf(c: { view: View; size: { w: number; h: number } }) {
  const a = screenToWorld(c.view, { x: 0, y: 0 });
  const b = screenToWorld(c.view, { x: c.size.w, y: c.size.h });
  const rect = { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  return { ...rect, centre: { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 } };
}

export interface InsertContext {
  design: Design | null;
  page: string | null;
  view: View;
  size: { w: number; h: number };
  /** The measured boxes of the elements, by board, in board pixels. */
  boxes: Record<string, Record<string, Box>>;
  /** Says a thing in the live line for a screen reader. */
  announce: (text: string) => void;
  /** Selects the element just placed, on its board. */
  select: (board: string, id: string) => void;
  /** Applies a change to the design, as one History step. */
  act: (ops: DesignOp[], label: string) => void;
}

/** The boxes of the elements straight on a board, as measured on screen; from their own style until they have been measured. */
export function takenBoxes(board: Board, measured: Record<string, Box> = {}): Box[] {
  return board.root.children.flatMap((ch) => {
    if (!('tag' in ch)) return [];
    const box = measured[ch.id];
    if (box) return [{ x: box.x, y: box.y, w: box.w, h: box.h }];
    const size = (name: string) => parseFloat(ch.style[name] ?? '') || 0;
    return [{ x: size('left'), y: size('top'), w: size('width'), h: size('height') }];
  });
}

/**
 * Everything the Insert menu puts on a board that is not a shape or text: pictures from a file, the clipboard or a drop.
 * The editor holds only the wiring; the rules are in picture.ts and the upload in pictureUpload.ts.
 */
export function useInserts(ctx: InsertContext) {
  const [note, setNote] = useState<string | null>(null);
  const [iconsOpen, setIconsOpen] = useState(false);
  const latest = useRef(ctx);
  useEffect(() => {
    latest.current = ctx;
  });

  /** Puts one picture on the board under the pointer, else the board in view. One change on the server, so one Undo. */
  const placePicture = useCallback(async (file: File, pointer: { x: number; y: number } | null) => {
    const c = latest.current;
    const problem = checkPictureFile(file);
    if (problem) {
      setNote(problem);
      c.announce(problem);
      return;
    }
    if (!c.design || !c.page) return;
    const boards = c.design.boards.filter((b) => b.page === c.page);
    const rect = viewRectOf(c);
    const board = pointer ? targetBoard(boards, pointer, rect.centre) : boardInView(boards, rect);
    if (!board) {
      const words = 'Move the view over a board first, then add the picture.';
      setNote(words);
      c.announce(words);
      return;
    }
    const size = pictureSize(await naturalSize(file), board.w);
    // Dropped on a board: where it lands. Otherwise the part of the board in view. Never over the last thing added.
    const first = pointer ? placeAt(board, { x: pointer.x - board.x, y: pointer.y - board.y }, size) : visibleSpot(board, rect, size);
    const at = clearSpot(first, takenBoxes(board, c.boxes[board.id]), size, board);
    const assetId = newAssetId();
    const id = newRequestId().slice(0, 12);
    const element: DesignElement = pictureElement(id, assetId, altFromName(file.name), size, at);
    const result = await sendPicture(c.design.id, file, assetId, { board: board.id, at: { parent: board.root.id, index: board.root.children.length }, element });
    if (!result.ok) {
      setNote(result.error);
      c.announce(result.error);
      return;
    }
    setNote(null);
    c.select(board.id, id);
    c.announce('Added a picture');
  }, []);

  /**
   * Puts one element made by `build` on the board most in view, in the part of it that is in view, and selects it. The size is
   * given per board, so the element suits the board it lands on. One History step. Says what was added, or why it could not be.
   */
  const placeAtView = useCallback((label: string, sizeFor: (board: Board) => { w: number; h: number }, build: (id: string, at: { x: number; y: number }, board: Board) => DesignElement) => {
    const c = latest.current;
    if (!c.design || !c.page) return;
    const boards = c.design.boards.filter((b) => b.page === c.page);
    const rect = viewRectOf(c);
    const board = boardInView(boards, rect);
    if (!board) {
      const words = `Move the view over a board first, then add ${label}.`;
      setNote(words);
      c.announce(words);
      return;
    }
    const size = sizeFor(board);
    const at = clearSpot(visibleSpot(board, rect, size), takenBoxes(board, c.boxes[board.id]), size, board);
    const id = newRequestId().slice(0, 12);
    c.act([{ op: 'insert', board: board.id, at: { parent: board.root.id, index: board.root.children.length }, element: build(id, at, board) }], `Added ${label}`);
    c.select(board.id, id);
    setNote(null);
  }, []);

  /** Puts an icon in the part of the board in view, a size to suit the board. */
  const placeIcon = useCallback((name: string) => {
    setIconsOpen(false);
    placeAtView(`the ${name} icon`, (b) => ({ w: iconSizeFor(b), h: iconSizeFor(b) }), (id, at, b) => iconElement(id, name, at, iconSizeFor(b)));
  }, [placeAtView]);

  /** Puts a table of three by three in the part of the board in view: a heading row and two blank rows, text sized to the board. */
  const placeTable = useCallback(() => {
    const grid = [['Heading 1', 'Heading 2', 'Heading 3'], ['', '', ''], ['', '', '']];
    placeAtView('a table', tableSizeFor, (id, at, b) => tableElement(id, grid, at, textSizeFor(b)));
  }, [placeAtView]);

  /** Puts a chart of a kind, with sample numbers to type over, in the part of the board in view, sized to the board. */
  const placeChart = useCallback((kind: ChartKind) => {
    placeAtView(kind === 'donut' ? 'a donut chart' : kind === 'line' ? 'a line chart' : 'a bar chart', chartSizeFor, (id, at, b) => chartElement(id, sampleChart(kind), at, chartSizeFor(b).w / CHART_DRAWN_WIDTH));
  }, [placeAtView]);

  /** The Picture item: opens the file chooser for one picture. */
  const choosePicture = useCallback(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml';
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) void placePicture(file, null);
    };
    input.click();
  }, [placePicture]);

  // A picture on the clipboard is placed in view. Not while typing, so pasted words still go to the field.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'));
      if (!file) return;
      e.preventDefault();
      void placePicture(file, null);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [placePicture]);

  /** Spread on the canvas: a file dropped on it is placed where it lands. */
  const dropProps = {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('image/') || f.type === 'image/svg+xml') ?? e.dataTransfer.files[0];
      if (!file) return;
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      const c = latest.current;
      void placePicture(file, screenToWorld(c.view, { x: e.clientX - r.left, y: e.clientY - r.top }));
    },
  };

  return { note, clearNote: () => setNote(null), choosePicture, openIcons: () => setIconsOpen(true), iconsOpen, closeIcons: () => setIconsOpen(false), placeIcon, placeChart, placeTable, dropProps };
}
