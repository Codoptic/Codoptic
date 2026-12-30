/**
 * What the model is told about the design before each turn: the open board, the selection, and the elements the person
 * changed by hand since the model last looked (from the store's history). The person's text is data; this only describes.
 */
import type { Design } from '../types';

export interface ContextInput {
  design: Design;
  boardId?: string;
  selectedId?: string;
  /** Element ids the person changed since the model's last look, from the history. */
  changedByHand?: string[];
}

const LIST_LIMIT = 40;

/** The short text the route puts in front of the person's words. */
export function designContext(input: ContextInput): string {
  const { design } = input;
  const lines: string[] = [];
  const board = design.boards.find((b) => b.id === input.boardId) ?? design.boards[0];
  if (board) lines.push(`Open board: ${board.id} "${board.name}" (${board.kind}, ${board.w} by ${board.fluid ? 'auto' : board.h} px).`);
  else lines.push('The design has no boards yet.');
  if (input.selectedId) lines.push(`Selected element: ${input.selectedId}.`);
  const changed = [...new Set(input.changedByHand ?? [])];
  if (changed.length) {
    const shown = changed.slice(0, LIST_LIMIT).join(', ');
    const more = changed.length > LIST_LIMIT ? ` and ${changed.length - LIST_LIMIT} more` : '';
    lines.push(`Changed by hand since you last looked: ${shown}${more}. Read the board before you change these.`);
  }
  return lines.join('\n');
}
