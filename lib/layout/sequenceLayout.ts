/**
 * Layout for a sequence diagram: participants as columns across the top, lifelines down, and the messages, notes and
 * frames as rows in the order they are written. Columns are sized so every message label fits between its two
 * participants, and nothing is routed: a message is a straight arrow across its rows.
 */

import type { Diagram, IRNode, SequenceItem } from '../ir/types';
import { measureText, wrapText } from './measure';
import type { LayoutEdge, LayoutRect, LayoutResult } from './elk';
import { shapeSize } from '../render/shapes';

export interface SequenceMessageGeometry {
  edgeId: string;
  from: string;
  to: string;
  kind: 'sync' | 'async' | 'reply' | 'self';
  label: string | null;
  y: number;
  fromX: number;
  toX: number;
}

export interface SequenceGeometry {
  lifelines: Array<{ id: string; x: number; top: number; bottom: number }>;
  messages: SequenceMessageGeometry[];
  activations: Array<{ id: string; x: number; top: number; bottom: number }>;
  notes: Array<{ x: number; y: number; width: number; height: number; lines: string[] }>;
  frames: Array<{
    keyword: string;
    label: string;
    x: number;
    y: number;
    width: number;
    height: number;
    dividers: Array<{ y: number; label: string }>;
  }>;
}

const MESSAGE_ROW = 40;
const SELF_ROW = 46;
const FRAME_HEAD = 30;
const FRAME_DIVIDER = 28;
const FRAME_PAD = 56;
const LABEL_FONT = 10.5;
const MIN_COLUMN_GAP = 170;
const NOTE_FONT = 10;
const NOTE_MAX_WIDTH = 220;
/** Width of a self-call's loop, to the right of its lifeline. */
export const SELF_LOOP_WIDTH = 34;
const NOTE_LINE_HEIGHT = 13;

interface Frame {
  keyword: string;
  label: string;
  top: number;
  dividers: Array<{ y: number; label: string }>;
}

export function layoutSequence(diagram: Diagram): LayoutResult {
  const seq = diagram.sequence!;
  const nodesById = new Map<string, IRNode>(diagram.nodes.map((n) => [n.id, n]));
  const participants = seq.participants.filter((id) => nodesById.has(id));
  const index = new Map(participants.map((id, i) => [id, i]));
  const sizes = participants.map((id) => shapeSize(nodesById.get(id)!));
  const headerHeight = Math.max(44, ...sizes.map((s) => s.height));

  // Column gaps: wide enough for each label, and for neighbouring headers.
  const gaps = participants.slice(1).map((_, i) => Math.max(MIN_COLUMN_GAP, (sizes[i]!.width + sizes[i + 1]!.width) / 2 + 24));
  for (const item of seq.items) {
    if (item.type !== 'message') continue;
    const a = index.get(item.from);
    const b = index.get(item.to);
    if (a === undefined || b === undefined) continue;
    const label = item.label ?? '';
    const labelWidth = label ? measureText(label, LABEL_FONT).width : 0;
    const width = labelWidth + 40;
    if (a === b) {
      // A self-call's loop and label sit to the right of its lifeline.
      if (a < gaps.length) gaps[a] = Math.max(gaps[a]!, SELF_LOOP_WIDTH + labelWidth + 24);
      continue;
    }
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const span = hi - lo;
    for (let g = lo; g < hi; g += 1) gaps[g] = Math.max(gaps[g]!, width / span);
  }

  // Lifeline x positions, left to right, from a zero origin (moved later so the bbox starts at 0).
  const xs: number[] = [];
  let cursor = 0;
  participants.forEach((_, i) => {
    if (i > 0) cursor += gaps[i - 1]!;
    xs.push(cursor);
  });

  const messages: SequenceMessageGeometry[] = [];
  const notes: SequenceGeometry['notes'] = [];
  const frames: SequenceGeometry['frames'] = [];
  const activations: SequenceGeometry['activations'] = [];
  const openFrames: Frame[] = [];
  const stacks = new Map<string, Array<{ id: string; top: number; x: number; depth: number }>>();
  const lastY = { value: 0 };
  let y = headerHeight + 36;

  const column = (id: string) => index.get(id) ?? 0;

  function openActivation(id: string, top: number) {
    const stack = stacks.get(id) ?? [];
    stacks.set(id, stack);
    stack.push({ id, top, x: xs[column(id)]!, depth: stack.length });
  }
  function closeActivation(id: string, bottom: number) {
    const stack = stacks.get(id);
    const open = stack?.pop();
    if (!open) return;
    activations.push({ id, x: open.x + open.depth * 5, top: open.top, bottom });
  }

  for (const item of seq.items as SequenceItem[]) {
    if (item.type === 'message') {
      const fromX = xs[column(item.from)] ?? 0;
      const toX = xs[column(item.to)] ?? 0;
      if (item.kind === 'self') {
        const rowY = y + 14;
        messages.push({ edgeId: item.edgeId, from: item.from, to: item.to, kind: item.kind, label: item.label, y: rowY, fromX, toX });
        openActivation(item.to, rowY - 6);
        closeActivation(item.to, rowY + 18);
        y += SELF_ROW;
        lastY.value = y;
        continue;
      }
      const rowY = y + MESSAGE_ROW / 2;
      messages.push({ edgeId: item.edgeId, from: item.from, to: item.to, kind: item.kind, label: item.label, y: rowY, fromX, toX });
      if (item.kind === 'sync') openActivation(item.to, rowY);
      if (item.kind === 'reply') closeActivation(item.from, rowY);
      y += MESSAGE_ROW;
      lastY.value = y;
    } else if (item.type === 'note') {
      const cols = item.over.map((id) => column(id));
      const text = item.text ?? '';
      const lines = wrapText(text, NOTE_FONT, NOTE_MAX_WIDTH - 16, 1.2);
      const longest = Math.max(0, ...lines.map((line) => measureText(line, NOTE_FONT).width));
      const width = Math.min(NOTE_MAX_WIDTH, Math.max(110, Math.ceil(longest * 1.1 + 22)));
      const height = Math.max(26, Math.ceil(lines.length * NOTE_LINE_HEIGHT + 14));
      const first = Math.min(...cols);
      const last = Math.max(...cols);
      let x: number;
      let noteWidth = width;
      if (item.side === 'left') x = xs[first]! - width - 12;
      else if (item.side === 'right') x = xs[first]! + 12;
      else if (first === last) x = xs[first]! - width / 2;
      else {
        // A note over several participants spans from the first lifeline to the last.
        x = xs[first]! - 40;
        noteWidth = xs[last]! + 40 - x;
      }
      notes.push({ x, y, width: noteWidth, height, lines });
      y += height + 10;
      lastY.value = y;
    } else if (item.type === 'frame-start') {
      openFrames.push({ keyword: item.keyword, label: item.label, top: y, dividers: [] });
      y += FRAME_HEAD;
    } else if (item.type === 'frame-else') {
      const frame = openFrames[openFrames.length - 1];
      if (frame) frame.dividers.push({ y, label: item.label });
      y += FRAME_DIVIDER;
    } else if (item.type === 'frame-end') {
      const frame = openFrames.pop();
      if (frame) {
        const left = (xs[0] ?? 0) - FRAME_PAD;
        const right = (xs[xs.length - 1] ?? 0) + FRAME_PAD;
        frames.push({
          keyword: frame.keyword,
          label: frame.label,
          x: left,
          y: frame.top,
          width: right - left,
          height: y + 8 - frame.top,
          dividers: frame.dividers,
        });
      }
      y += 12;
    }
  }
  // Frames never closed run to the end of the diagram.
  for (const frame of openFrames.reverse()) {
    frames.push({
      keyword: frame.keyword,
      label: frame.label,
      x: (xs[0] ?? 0) - FRAME_PAD,
      y: frame.top,
      width: (xs[xs.length - 1] ?? 0) - (xs[0] ?? 0) + 2 * FRAME_PAD,
      height: y + 8 - frame.top,
      dividers: frame.dividers,
    });
  }
  const bottom = Math.max(lastY.value, y) + 12;
  for (const [id, stack] of stacks) {
    while (stack.length) closeActivation(id, bottom);
  }

  // Header boxes sit on the lifeline's x, top-aligned.
  const headers = participants.map((id, i) => {
    const size = sizes[i]!;
    return { id, rect: { x: xs[i]! - size.width / 2, y: 0, width: size.width, height: size.height } };
  });

  // Bounding box, then shift so it starts at zero.
  const boxes: LayoutRect[] = [
    ...headers.map((h) => h.rect),
    ...notes.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
    ...frames.map((f) => ({ x: f.x, y: f.y, width: f.width, height: f.height })),
    ...messages.flatMap((m) => {
      const labelW = m.label ? measureText(m.label, LABEL_FONT).width : 0;
      const mid = (m.fromX + m.toX) / 2;
      const extra = m.kind === 'self' ? SELF_LOOP_WIDTH + labelW + 16 : 0;
      return [{ x: Math.min(m.fromX, m.toX) - 2, y: m.y - 24, width: Math.abs(m.toX - m.fromX) + 4 + extra, height: 36 }, { x: mid - labelW / 2, y: m.y - 16, width: labelW, height: 14 }];
    }),
  ];
  const minX = Math.min(0, ...boxes.map((b) => b.x));
  const maxX = Math.max(0, ...boxes.map((b) => b.x + b.width));
  const maxY = Math.max(bottom, ...boxes.map((b) => b.y + b.height));
  const dx = -minX;

  const shift = (v: number) => v + dx;
  const nodes = new Map<string, LayoutRect>();
  for (const h of headers) nodes.set(h.id, { ...h.rect, x: shift(h.rect.x) });

  const geometry: SequenceGeometry = {
    lifelines: participants.map((id, i) => ({
      id,
      x: shift(xs[i]!),
      top: headerHeight,
      bottom,
    })),
    messages: messages.map((m) => ({ ...m, fromX: shift(m.fromX), toX: shift(m.toX) })),
    activations: activations.map((a) => ({ ...a, x: shift(a.x) - 5 })),
    notes: notes.map((n) => ({ ...n, x: shift(n.x) })),
    frames: frames.map((f) => ({ ...f, x: shift(f.x) })),
  };

  const edges = new Map<string, LayoutEdge>();
  for (const m of messages) {
    const start = { x: shift(m.fromX), y: m.y };
    const end = { x: shift(m.toX), y: m.y };
    edges.set(m.edgeId, { id: m.edgeId, source: m.from, target: m.to, bends: [], start, end });
  }

  return {
    nodes,
    groups: new Map(),
    edges,
    bbox: { x: 0, y: 0, width: maxX - minX, height: maxY },
    sequence: geometry,
  };
}
