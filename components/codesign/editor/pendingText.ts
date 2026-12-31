/**
 * A text box that is open for its first words. It is shown at once, and it becomes an element (one change) only when the person
 * has written words in it; a box left with its stand-in word goes away without touching the design. Escape keeps the words, as it does elsewhere.
 */
import type { DesignElement } from '@/lib/codesign/types';
import { TEXT_STANDIN } from './insertElement';

export interface PendingText {
  board: string;
  id: string;
  /** Top left on the board, in board pixels. */
  at: { x: number; y: number };
  size: { w: number; h: number };
  /** The element it becomes, with the stand-in words. */
  el: DesignElement;
}

/** The words to keep, or null when the box should go away: nothing typed, or only the stand-in left as it was. */
export function wordsToKeep(typed: string | null): string | null {
  if (typed === null || typed.trim() === '' || typed === TEXT_STANDIN) return null;
  return typed;
}
