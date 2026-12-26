'use client';

import type { Box, View } from './canvasView';

/** Below this zoom the names in the boxes are too small to read: the group names stand in for them, and the badges step aside. */
export const OVERVIEW_SCALE = 0.5;
const HEIGHT = 24;
const CHAR = 7.5;

export interface OverviewLabel {
  id: string;
  name: string;
  left: number;
  top: number;
  width: number;
}

/** Where each group's name goes on screen, largest group first; one that would cover another is left out. */
export function overviewLabels(groups: Array<{ id: string; name: string; label?: string | null; depth: number }>, boxOf: (id: string) => Box | null, view: View): OverviewLabel[] {
  const placed: OverviewLabel[] = [];
  const candidates = groups
    .map((group) => ({ group, box: boxOf(group.id) }))
    .filter((item): item is { group: (typeof groups)[number]; box: Box } => item.box !== null)
    .sort((a, b) => a.group.depth - b.group.depth || b.box.width * b.box.height - a.box.width * a.box.height);
  for (const { group, box } of candidates) {
    const name = group.label || group.name;
    const width = Math.min(200, name.length * CHAR + 16);
    const left = view.x + (box.x + box.width / 2) * view.scale - width / 2;
    const top = view.y + (box.y + box.height / 2) * view.scale - HEIGHT / 2;
    const covers = placed.some((other) => left < other.left + other.width + 4 && other.left < left + width + 4 && top < other.top + HEIGHT + 2 && other.top < top + HEIGHT + 2);
    if (!covers) placed.push({ id: group.id, name, left, top, width });
  }
  return placed;
}

/** Group names at a readable size over a picture seen from far away. Over the canvas, not in the picture, so exports never include them. */
export function OverviewLabels({ groups, boxOf, viewport }: { groups: Array<{ id: string; name: string; label: string | null; parentId: string | null }>; boxOf: (id: string) => Box | null; viewport: View }) {
  const parents = new Map(groups.map((group) => [group.id, group.parentId]));
  const depth = (id: string): number => {
    let steps = 0;
    for (let at = parents.get(id); at && steps < 20; at = parents.get(at)) steps += 1;
    return steps;
  };
  return (
    <div aria-hidden data-overview-layer className="pointer-events-none absolute inset-0 z-[5]">
      {overviewLabels(groups.map((group) => ({ ...group, depth: depth(group.id) })), boxOf, viewport).map((label) => (
        <span
          key={label.id}
          className="absolute flex h-6 items-center justify-center rounded-md border border-ink-700 bg-ink-900/90 px-2 text-[13px] font-medium text-ink-100"
          style={{ left: label.left, top: label.top, width: label.width }}
        >
          <span className="truncate">{label.name}</span>
        </span>
      ))}
    </div>
  );
}
