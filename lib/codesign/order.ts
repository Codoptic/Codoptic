/**
 * The order boards are read in: page by page, row by row, left to right. Exports, hand-offs and the arrow keys all use it.
 * The stored list is in the order boards were saved, and an agent's writers finish in any order, so a deck exported from that
 * list opened on its third slide (31 Dec 2026).
 */
interface Placed { id: string; page?: string; x: number; y: number; h: number }

export function readingOrder<T extends Placed>(boards: readonly T[], pages: ReadonlyArray<{ id: string }> = []): T[] {
  const pageOf = (b: T) => { const at = pages.findIndex((p) => p.id === b.page); return at < 0 ? pages.length : at; };
  const out: T[] = [];
  const byPage = new Map<number, T[]>();
  for (const b of boards) byPage.set(pageOf(b), [...(byPage.get(pageOf(b)) ?? []), b]);
  for (const key of [...byPage.keys()].sort((a, b) => a - b)) {
    // A board joins a row when it starts in the upper half of the row's first board, so a small nudge does not make a new row.
    const rows: T[][] = [];
    for (const b of byPage.get(key)!.sort((a, c) => a.y - c.y || a.x - c.x)) {
      const row = rows.at(-1);
      if (row && b.y < row[0]!.y + row[0]!.h / 2) row.push(b);
      else rows.push([b]);
    }
    for (const row of rows) out.push(...row.sort((a, c) => a.x - c.x || a.y - c.y));
  }
  return out;
}

/** The ids of every board of a design, in reading order. */
export function boardIdsInOrder(design: { boards: readonly Placed[]; pages?: ReadonlyArray<{ id: string }> }): string[] {
  return readingOrder(design.boards, design.pages).map((b) => b.id);
}
