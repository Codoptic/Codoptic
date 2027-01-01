/**
 * Where an element is drawn during a drag, for the outline and the handles. A free drag moves the element in the frame, which
 * reports the moved box, so adding the drag's offset again would draw the outline ahead of the element. Only a drag that is
 * reordering in a row or column (no frame move) needs the offset added here.
 */
export function dragShift(drag: { kind: string; board?: string; layout?: boolean } | null, live: { dx: number; dy: number } | null, boardId: string): { x: number; y: number } {
  if (!live || !drag || drag.kind !== 'elements' || drag.board !== boardId || !drag.layout) return { x: 0, y: 0 };
  return { x: live.dx, y: live.dy };
}

/** An element is in the flow of its parent when the parent is a row, column or grid and the element is not taken out of it. */
export function inFlow(parent: { style: Record<string, string> } | null, element: { style: Record<string, string> } | null): boolean {
  if (!parent || !element) return false;
  const inRow = /flex|grid/.test(parent.style.display ?? '');
  const taken = /absolute|fixed/.test(element.style.position ?? '');
  return inRow && !taken;
}

/** Where a gap's distance label goes, in screen pixels from the box centre: inside the gap when the number fits, else just beside it. */
export function gapLabelAt(centre: { x: number; y: number }, side: 'left' | 'right' | 'above' | 'below', px: number, zoom: number): { x: number; y: number; inside: boolean } {
  const text = String(Math.round(px));
  const labelW = text.length * 7 + 8;
  const labelH = 16;
  const span = px * zoom;
  const horizontal = side === 'left' || side === 'right';
  const fits = horizontal ? span >= labelW : span >= labelH;
  if (fits) return { x: centre.x, y: centre.y, inside: true };
  const out = horizontal ? labelW / 2 + 4 : labelH / 2 + 4;
  const sign = side === 'left' || side === 'above' ? -1 : 1;
  return horizontal ? { x: centre.x + sign * out, y: centre.y, inside: false } : { x: centre.x, y: centre.y + sign * out, inside: false };
}
