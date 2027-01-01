/**
 * Puts an existing board at a preset size. The board's own size and the size of its paper (its root element) change in one
 * change, so undo puts both back together. Pure: the panel sends what this returns.
 */
import type { BoardKind, DesignOp, Board } from '../types';

export interface SizePreset { id: string; label: string; w: number; h: number; kind: BoardKind }

export function sizeOps(board: Board, preset: SizePreset): DesignOp[] {
  return [
    { op: 'board.set', board: board.id, set: { w: preset.w, h: preset.h, kind: preset.kind } },
    { op: 'style', board: board.id, id: board.root.id, set: { width: `${preset.w}px`, height: `${preset.h}px` } },
  ];
}

/** The preset a board already has, by its size, or undefined when it has another size. */
export function presetOf(board: Pick<Board, 'w' | 'h'>, presets: SizePreset[]): SizePreset | undefined {
  return presets.find((p) => p.w === board.w && p.h === board.h);
}
