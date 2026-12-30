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
