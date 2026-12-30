/** Maps a key press to a canvas action. Pure, so the shortcut table is tested without a browser. */
export type CanvasAction = 'undo' | 'redo' | 'fit' | 'actual' | 'zoom-in' | 'zoom-out' | 'pan-hold';

export interface KeyInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  /** True while a text field, editable area or select has focus: its own keys win. */
  inField: boolean;
}

export function actionFor(e: KeyInput): CanvasAction | null {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && (e.key === 'z' || e.key === 'Z') && !e.inField) return e.shiftKey ? 'redo' : 'undo';
  if (e.inField || e.altKey) return null;
  if (e.key === ' ') return 'pan-hold';
  if (e.key === '!' || (e.shiftKey && e.key === '1')) return 'fit';
  if (e.key === ')' || (e.shiftKey && e.key === '0')) return 'actual';
  if (e.key === '+' || e.key === '=') return 'zoom-in';
  if (e.key === '-' || e.key === '_') return 'zoom-out';
  return null;
}

export type EditAction = 'delete' | 'duplicate' | 'copy' | 'paste' | 'group' | 'ungroup' | 'forward' | 'back' | 'lock';

/** Edits of the selection. Backspace and Delete are left to text fields. */
export function editActionFor(e: KeyInput): EditAction | null {
  const mod = e.metaKey || e.ctrlKey;
  if ((e.key === 'Backspace' || e.key === 'Delete') && !e.inField && !mod) return 'delete';
  if (e.inField || e.altKey) return null;
  if (mod && (e.key === 'd' || e.key === 'D')) return 'duplicate';
  if (mod && (e.key === 'c' || e.key === 'C')) return 'copy';
  if (mod && (e.key === 'v' || e.key === 'V')) return 'paste';
  if (mod && (e.key === 'g' || e.key === 'G')) return e.shiftKey ? 'ungroup' : 'group';
  if (mod && (e.key === 'l' || e.key === 'L') && e.shiftKey) return 'lock';
  if (mod && e.key === ']') return 'forward';
  if (mod && e.key === '[') return 'back';
  return null;
}

/** Cmd or Ctrl with A selects everything on the board in focus (or every board when none is chosen). */
export function selectAllFor(e: KeyInput): boolean {
  return (e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A') && !e.inField;
}

/** An arrow key nudges the selection: one pixel, or ten with Shift. */
export function nudgeFor(e: KeyInput): { dx: number; dy: number } | null {
  if (e.inField || e.altKey || e.metaKey || e.ctrlKey) return null;
  const step = e.shiftKey ? 10 : 1;
  if (e.key === 'ArrowLeft') return { dx: -step, dy: 0 };
  if (e.key === 'ArrowRight') return { dx: step, dy: 0 };
  if (e.key === 'ArrowUp') return { dx: 0, dy: -step };
  if (e.key === 'ArrowDown') return { dx: 0, dy: step };
  return null;
}

export type InsertKind = 'text' | 'rectangle' | 'circle' | 'line' | 'arrow';

/** A bare letter adds an element: T text, R rectangle, O circle, L line, A arrow. Not while typing, and not with a modifier. */
export function insertFor(e: KeyInput): InsertKind | null {
  if (e.inField || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return null;
  const k = e.key.toLowerCase();
  if (k === 't') return 'text';
  if (k === 'r') return 'rectangle';
  if (k === 'o') return 'circle';
  if (k === 'l') return 'line';
  if (k === 'a') return 'arrow';
  return null;
}

/** Option with an arrow jumps to another board: right and down go on to the next, left and up go back to the previous. */
export function boardJumpFor(e: KeyInput): 'next' | 'prev' | null {
  if (e.inField || !e.altKey || e.metaKey || e.ctrlKey) return null;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') return 'next';
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') return 'prev';
  return null;
}

/** A question mark opens the help sheet of keys. Not while typing. */
export function helpFor(e: KeyInput): boolean {
  return e.key === '?' && !e.inField && !e.metaKey && !e.ctrlKey && !e.altKey;
}

/** The letter I opens the Insert menu. Not while typing, and not with a modifier. */
export function insertMenuFor(e: KeyInput): boolean {
  if (e.inField || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return false;
  return e.key.toLowerCase() === 'i';
}
