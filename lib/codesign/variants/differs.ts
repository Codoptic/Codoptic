import type { Design } from '../types';

/** Whether the copy's look or its board (or every board, for the whole design) differs from the original. A turn that changed nothing is not a version. */
export function differs(original: Design, copy: Design, boardId: string | undefined): boolean {
  const pick = (d: Design) => JSON.stringify({
    boards: boardId ? d.boards.filter((b) => b.id === boardId) : d.boards,
    tokens: d.tokens,
    states: d.states,
    components: d.components,
  });
  return pick(original) !== pick(copy);
}
