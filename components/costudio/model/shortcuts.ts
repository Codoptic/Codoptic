export type Shortcut = 'play' | 'next' | 'previous' | 'undo' | 'redo' | 'split';

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  /** The tag of the element with the focus, upper case, as DOM gives it. */
  targetTag: string;
  /** The focus is in text the person types in (a contenteditable box), which is as good as a text box. */
  editable?: boolean;
}

/** Tags where a letter, a space or an arrow belongs to the person typing or choosing, not to the film. */
const TYPING = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'OPTION']);

/** The film's keys. Cmd or Ctrl with Z takes back, and with Shift puts back, even while a box has the focus. */
export function shortcutFor(e: KeyLike): Shortcut | null {
  const cmd = e.metaKey || e.ctrlKey;
  if (cmd && e.key.toLowerCase() === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (cmd && e.key.toLowerCase() === 'y') return 'redo';
  if (TYPING.has(e.targetTag) || cmd || e.altKey) return null;
  if (e.editable) return null;
  if (e.key.toLowerCase() === 's') return 'split';
  if (e.key === ' ') return 'play';
  if (e.key === 'ArrowRight') return 'next';
  if (e.key === 'ArrowLeft') return 'previous';
  return null;
}
