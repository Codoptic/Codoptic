/**
 * SVG for a sequence diagram: participant headers, lifelines, frames, activation bars, notes and messages. Built as a
 * string so the canvas (through dangerouslySetInnerHTML) and the export use the same markup.
 */

import type { Diagram } from '../ir/types';
import type { LayoutResult } from '../layout/elk';
import { SELF_LOOP_WIDTH } from '../layout/sequenceLayout';
import { measureText } from '../layout/measure';
import { paletteFor, themeFor, type RenderThemeMode } from './theme';
import { ARROW_FWD_ID, ARROW_OPEN_ID } from './markers';
import { nodeMarkup } from './shapes';

export interface SequenceMarkupOptions {
  mode?: RenderThemeMode;
  selectedId?: string | null;
  multiSelectedIds?: ReadonlySet<string>;
}

const LABEL_FONT = 10.5;
const NOTE_FONT = 10;
const NOTE_LINE_HEIGHT = 13;
const ACTIVATION_WIDTH = 10;

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function sequenceMarkup(diagram: Diagram, layout: LayoutResult, opts: SequenceMarkupOptions = {}): string {
  const geometry = layout.sequence;
  if (!geometry) return '';
  const mode = opts.mode ?? 'dark';
  const theme = themeFor(mode);
  const selected = (id: string) => opts.selectedId === id || (opts.multiSelectedIds?.has(id) ?? false);
  const nodesById = new Map(diagram.nodes.map((n) => [n.id, n]));
  const line = theme.edgeStroke;
  const out: string[] = [];

  for (const lifeline of geometry.lifelines) {
    out.push(
      `<path data-kind="lifeline" data-id="${esc(lifeline.id)}" d="M ${lifeline.x} ${lifeline.top} L ${lifeline.x} ${lifeline.bottom}" fill="none" stroke="${line}" stroke-width="1" stroke-dasharray="5 5" />`,
    );
  }

  for (const frame of geometry.frames) {
    const tabText = `${frame.keyword}${frame.label ? ` ${frame.label}` : ''}`;
    const tabWidth = Math.ceil(measureText(tabText, 10).width * 1.15 + 20);
    out.push(
      `<g data-kind="frame">` +
        `<rect x="${frame.x}" y="${frame.y}" width="${frame.width}" height="${frame.height}" fill="none" stroke="${line}" stroke-width="1" />` +
        `<rect x="${frame.x}" y="${frame.y}" width="${tabWidth}" height="18" fill="${theme.background}" fill-opacity="0.86" stroke="${line}" stroke-width="1" />` +
        `<text x="${frame.x + 8}" y="${frame.y + 9}" dominant-baseline="middle" fill="${theme.labelFill}" font-size="10" font-family="Inter, sans-serif" font-weight="600">${esc(frame.keyword)}${frame.label ? ` <tspan font-weight="400">${esc(frame.label)}</tspan>` : ''}</text>` +
        frame.dividers
          .map(
            (d) =>
              `<path d="M ${frame.x} ${d.y} L ${frame.x + frame.width} ${d.y}" fill="none" stroke="${line}" stroke-width="1" stroke-dasharray="4 3" />` +
              (d.label
                ? `<text x="${frame.x + 8}" y="${d.y + 12}" fill="${theme.labelFill}" font-size="10" font-family="Inter, sans-serif">[${esc(d.label)}]</text>`
                : ''),
          )
          .join('') +
        `</g>`,
    );
  }

  for (const a of geometry.activations) {
    out.push(
      `<rect data-kind="activation" data-id="${esc(a.id)}" x="${a.x}" y="${a.top}" width="${ACTIVATION_WIDTH}" height="${Math.max(0, a.bottom - a.top)}" fill="${theme.background}" stroke="${line}" stroke-width="1" />`,
    );
  }

  for (const note of geometry.notes) {
    const textLines = note.lines
      .map((text, index) => `<tspan x="${note.x + 8}" dy="${index === 0 ? 0 : NOTE_LINE_HEIGHT}">${esc(text)}</tspan>`)
      .join('');
    out.push(
      `<g data-kind="note">` +
        `<rect x="${note.x}" y="${note.y}" width="${note.width}" height="${note.height}" rx="3" ry="3" fill="${theme.background}" stroke="${line}" stroke-width="1" stroke-dasharray="3 3" />` +
        `<text x="${note.x + 8}" y="${note.y + 7 + NOTE_FONT}" fill="${theme.labelFill}" font-size="${NOTE_FONT}" font-family="Inter, sans-serif">${textLines}</text>` +
        `</g>`,
    );
  }

  for (const m of geometry.messages) {
    const isSelected = selected(m.edgeId);
    const stroke = isSelected ? theme.edgeHover : line;
    const width = isSelected ? 1.7 : 1.1;
    let d: string;
    let labelX: number;
    let labelY: number;
    let labelAnchor = 'middle';
    if (m.kind === 'self') {
      const x = m.fromX;
      d = `M ${x} ${m.y} L ${x + SELF_LOOP_WIDTH} ${m.y} L ${x + SELF_LOOP_WIDTH} ${m.y + 18} L ${x} ${m.y + 18}`;
      labelX = x + SELF_LOOP_WIDTH + 6;
      labelY = m.y + 9;
      labelAnchor = 'start';
    } else {
      d = `M ${m.fromX} ${m.y} L ${m.toX} ${m.y}`;
      labelX = (m.fromX + m.toX) / 2;
      labelY = m.y - 6;
    }
    const marker = m.kind === 'sync' || m.kind === 'self' ? ARROW_FWD_ID : ARROW_OPEN_ID;
    const dash = m.kind === 'reply' ? ' stroke-dasharray="4 4"' : '';
    const label = m.label
      ? `<text x="${labelX}" y="${labelY}" fill="${theme.labelFill}" font-size="${LABEL_FONT}" font-family="Inter, sans-serif" text-anchor="${labelAnchor}" dominant-baseline="${m.kind === 'self' ? 'middle' : 'auto'}">${esc(m.label)}</text>`
      : '';
    out.push(
      `<g data-id="${esc(m.edgeId)}" data-kind="edge" data-message="${m.kind}">` +
        `<path d="${d}" fill="none" stroke="transparent" stroke-width="12" stroke-linecap="round" class="${isSelected ? 'cursor-default' : 'cursor-pointer'}" />` +
        `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}"${dash} stroke-linejoin="round" stroke-linecap="round" marker-end="url(#${marker})" />` +
        label +
        `</g>`,
    );
  }

  for (const node of diagram.nodes) {
    const rect = layout.nodes.get(node.id);
    if (!rect || !nodesById.has(node.id)) continue;
    out.push(
      nodeMarkup(node, rect, {
        palette: paletteFor(node.color, mode),
        selected: selected(node.id),
        selectionRing: theme.selectionRing,
        color: node.color,
      }),
    );
  }

  return out.join('');
}
