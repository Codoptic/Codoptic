/** The rules of presenting: which boards, which key does what, where a click goes, how a board fits, and the back history. Pure. */
import type { Board, Design } from '@/lib/codesign/types';

/** Slides advance in order. Prototypes follow links. A web page is shown at a chosen width. */
export type PresentMode = 'slides' | 'prototype' | 'web';

export const PRESENT_WIDTHS = [
  { id: 'desktop', label: 'Desktop', w: 1440 },
  { id: 'tablet', label: 'Tablet', w: 768 },
  { id: 'phone', label: 'Phone', w: 390 },
] as const;

/**
 * The space the bars take at the top and bottom of the stage (a bar is 60 px tall), plus a 24 px gap, so the board never touches
 * the window edge or sits under a bar.
 */
export const BAR_ZONE = 84;

/** Boards with a phone or narrow size are shown in a device frame when they are prototyped. */
export const DEVICE_FRAME_MAX_W = 500;

/** The mode a design presents in, from its boards: a design of app screens or web pages is a prototype; anything else is slides. */
export function presentModeOf(design: Design, requested?: string): PresentMode {
  if (requested === 'slides' || requested === 'prototype' || requested === 'web') return requested;
  const screens = design.boards.filter((b) => b.kind === 'screen');
  if (screens.length > 0 && screens.length === design.boards.length) return 'prototype';
  return 'slides';
}

/** The boards in the order they are shown. Boards that are locked or hidden on the canvas still show. */
export function boardsInOrder(design: Design): Board[] {
  return [...design.boards];
}

/** Moves one step, never past either end. */
export function stepIndex(index: number, count: number, delta: number): number {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, index + delta));
}

export type KeyCommand = 'next' | 'prev' | 'first' | 'last' | 'exit' | 'notes' | 'fullscreen';

/** What a key does while presenting. Escape always leaves. */
export function keyCommand(key: string): KeyCommand | null {
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
    case 'PageDown':
    case ' ':
    case 'Enter':
      return 'next';
    case 'ArrowLeft':
    case 'ArrowUp':
    case 'PageUp':
    case 'Backspace':
      return 'prev';
    case 'Home':
      return 'first';
    case 'End':
      return 'last';
    case 'Escape':
      return 'exit';
    case 'n':
    case 'N':
      return 'notes';
    case 'f':
    case 'F':
      return 'fullscreen';
    default:
      return null;
  }
}

/** A click on the left third goes back; anywhere else goes on. */
export function clickCommand(x: number, width: number): 'next' | 'prev' {
  return width > 0 && x < width / 3 ? 'prev' : 'next';
}

/** The scale that fits a board inside the space, never larger than the space allows in either direction. */
export function fitScale(boardW: number, boardH: number, spaceW: number, spaceH: number): number {
  if (boardW <= 0 || boardH <= 0 || spaceW <= 0 || spaceH <= 0) return 1;
  return Math.min(spaceW / boardW, spaceH / boardH);
}

/** The words for progress, such as "3 of 12". */
export function progressText(index: number, count: number): string {
  return count === 0 ? 'No boards' : `${index + 1} of ${count}`;
}

/** A prototype's back history: the boards visited before the current one. */
export function visit(history: string[], current: string, target: string): string[] {
  return target === current ? history : [...history, current];
}

export function goBack(history: string[]): { history: string[]; target: string | null } {
  if (history.length === 0) return { history, target: null };
  const previous = history[history.length - 1]!;
  return { history: history.slice(0, -1), target: previous };
}

/** The address a press link opens, only when it is a web address. Anything else is not opened. */
export function safeHref(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * A web page shown at a chosen width: the board's own root takes the width of the frame and grows in height, so the page
 * lays out for that width. The design itself is not changed; only the copy shown in the frame is.
 */
export function fluidDesign(design: Design, boardId: string): Design {
  return {
    ...design,
    boards: design.boards.map((b) => {
      if (b.id !== boardId) return b;
      const style = { ...b.root.style, width: '100%', 'min-height': `${b.h}px`, height: 'auto' };
      return { ...b, root: { ...b.root, style } };
    }),
  };
}

/** The board a name points at: its id, or the one board whose root has that id. A root id shared by several boards (blank boards
 * all start with "root") names none, so the press does nothing rather than opening the wrong screen. */
export function boardNamed(boards: Board[], name: string): string | undefined {
  const byId = boards.find((b) => b.id === name);
  if (byId) return byId.id;
  const byRoot = boards.filter((b) => b.root.id === name);
  return byRoot.length === 1 ? byRoot[0]!.id : undefined;
}
