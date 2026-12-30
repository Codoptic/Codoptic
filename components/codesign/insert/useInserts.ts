'use client';

import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import type { Design, DesignElement, DesignOp } from '@/lib/codesign/types';
import { newRequestId } from '../client/planChange';
import { insertPoint } from '../editor/insertElement';
import { iconElement } from './icons';
import { altFromName, checkPictureFile, pictureElement, pictureSize, targetBoard } from './picture';
import { naturalSize, newAssetId, sendPicture } from './pictureUpload';
import { screenToWorld, type View } from '../canvas/viewport';

export interface InsertContext {
  design: Design | null;
  page: string | null;
  view: View;
  size: { w: number; h: number };
  /** Says a thing in the live line for a screen reader. */
  announce: (text: string) => void;
  /** Selects the element just placed, on its board. */
  select: (board: string, id: string) => void;
  /** Applies a change to the design, as one History step. */
  act: (ops: DesignOp[], label: string) => void;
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
    const centre = screenToWorld(c.view, { x: c.size.w / 2, y: c.size.h / 2 });
    const board = targetBoard(boards, pointer ?? centre, centre);
    if (!board) {
      const words = 'Move the view over a board first, then add the picture.';
      setNote(words);
      c.announce(words);
      return;
    }
    const size = pictureSize(await naturalSize(file), board.w);
    const at = insertPoint(board, { x: centre.x - board.x, y: centre.y - board.y }, size);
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

  /** Puts an icon at the middle of the view, on the board there. */
  const placeIcon = useCallback((name: string) => {
    setIconsOpen(false);
    const c = latest.current;
    if (!c.design || !c.page) return;
    const boards = c.design.boards.filter((b) => b.page === c.page);
    const centre = screenToWorld(c.view, { x: c.size.w / 2, y: c.size.h / 2 });
    const board = targetBoard(boards, centre, centre);
    if (!board) {
      const words = 'Move the view over a board first, then add the icon.';
      setNote(words);
      c.announce(words);
      return;
    }
    const at = insertPoint(board, { x: centre.x - board.x, y: centre.y - board.y }, { w: 48, h: 48 });
    const id = newRequestId().slice(0, 12);
    c.act([{ op: 'insert', board: board.id, at: { parent: board.root.id, index: board.root.children.length }, element: iconElement(id, name, at) }], `Added the ${name} icon`);
    c.select(board.id, id);
    setNote(null);
  }, []);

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

  return { note, clearNote: () => setNote(null), choosePicture, openIcons: () => setIconsOpen(true), iconsOpen, closeIcons: () => setIconsOpen(false), placeIcon, dropProps };
}
