'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { measureText } from '@/lib/layout/measure';
import type { Box, View } from './canvasView';

/** Below this zoom the names in the boxes are too small to read: the group names stand in for them, and the badges step aside. */
export const OVERVIEW_SCALE = 0.5;
const HEIGHT = 24;
/** The padding and border of a name, and a little for fonts that run wider than measured. */
const EDGES = 24;
/** Long enough for a full title; past this a name is shortened. */
const MAX_WIDTH = 320;
/** How near a name may come to the canvas's edge. */
const INSET = 6;
/** Below this, a line's label is smaller than 11 px on screen and is hidden until its line or box is hovered. */
export const LINE_LABEL_SCALE = 11 / 9.5;

export interface OverviewLabel {
  id: string;
  name: string;
  left: number;
  top: number;
  width: number;
}

/** Where each group's name goes on screen, largest group first, in the group's top corner where its own title would be, else just outside it. One with no free spot is left out. */
export function overviewLabels(groups: Array<{ id: string; name: string; label?: string | null; depth: number }>, boxOf: (id: string) => Box | null, view: View, boxes: Box[] = [], canvasWidth = Infinity, canvasHeight = Infinity): OverviewLabel[] {
  const placed: OverviewLabel[] = [];
  const onScreen = (b: Box) => ({ left: view.x + b.x * view.scale, top: view.y + b.y * view.scale, right: view.x + (b.x + b.width) * view.scale, bottom: view.y + (b.y + b.height) * view.scale });
  const candidates = groups
    .map((group) => ({ group, box: boxOf(group.id) }))
    .filter((item): item is { group: (typeof groups)[number]; box: Box } => item.box !== null)
    .sort((a, b) => a.group.depth - b.group.depth || b.box.width * b.box.height - a.box.width * a.box.height);
  for (const { group, box } of candidates) {
    const name = group.label || group.name;
    const width = Math.min(MAX_WIDTH, canvasWidth - 2 * INSET, Math.ceil(measureText(name, 13).width * 1.08) + EDGES);
    const area = onScreen(box);
    const inside = { left: view.x + (box.x + 10) * view.scale, top: view.y + (box.y + 8) * view.scale };
    // Its own corner first; when a box is in the way, just above or below the group.
    const spots = [inside, { left: area.left, top: area.top - HEIGHT - 2 }, { left: area.right - width, top: area.top - HEIGHT - 2 }, { left: area.left, top: area.bottom + 2 }, { left: area.right - width - 4, top: inside.top }, { left: (area.left + area.right - width) / 2, top: area.top - HEIGHT - 2 }, { left: area.right - width, top: area.bottom + 2 }];
    // A group that reaches past the edge of the canvas is still named in full, as long as some of it is in view.
    const inView = Number.isFinite(canvasWidth) && area.right > INSET && area.left < canvasWidth - INSET && area.bottom > INSET && area.top < canvasHeight - INSET;
    const free = spots.map((spot) => (inView ? { ...spot, left: Math.max(INSET, Math.min(spot.left, canvasWidth - width - INSET)), top: Math.max(INSET, Math.min(spot.top, canvasHeight - HEIGHT - INSET)) } : spot)).find(({ left, top }) => {
      const hitsBox = boxes.some((b) => {
        const s = onScreen(b);
        return left < s.right && s.left < left + width && top < s.bottom && s.top < top + HEIGHT;
      });
      return !hitsBox && !placed.some((other) => left < other.left + other.width + 4 && other.left < left + width + 4 && top < other.top + HEIGHT + 2 && other.top < top + HEIGHT + 2);
    });
    if (free) placed.push({ id: group.id, name, ...free, width });
  }
  return placed;
}

/** Group names at a readable size over a picture seen from far away. Over the canvas, not in the picture, so exports never include them. */
export function OverviewLabels({ groups, boxOf, viewport, boxes }: { groups: Array<{ id: string; name: string; label: string | null; parentId: string | null }>; boxOf: (id: string) => Box | null; viewport: View; boxes: Box[] }) {
  const layer = useRef<HTMLDivElement>(null);
  const [canvas, setCanvas] = useState({ width: Infinity, height: Infinity });
  // The layer covers the canvas. The view moves whenever the canvas is resized, so this runs then too.
  useLayoutEffect(() => {
    const next = { width: layer.current?.clientWidth || Infinity, height: layer.current?.clientHeight || Infinity };
    setCanvas((was) => (was.width === next.width && was.height === next.height ? was : next));
  }, [viewport]);
  const parents = new Map(groups.map((group) => [group.id, group.parentId]));
  const depth = (id: string): number => {
    let steps = 0;
    for (let at = parents.get(id); at && steps < 20; at = parents.get(at)) steps += 1;
    return steps;
  };
  return (
    <div ref={layer} aria-hidden data-overview-layer className="pointer-events-none absolute inset-0 z-[5]">
      {overviewLabels(groups.map((group) => ({ ...group, depth: depth(group.id) })), boxOf, viewport, boxes, canvas.width, canvas.height).map((label) => (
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
