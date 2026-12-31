/**
 * Fills one board from a layout: the words in, a board out. Each text slot's element is named after its slot, so the Layers list
 * shows the design's parts and a later layout switch can find the words the person now sees. The layout library does the drawing;
 * this module only checks the words, places them, and keeps the record of what they were.
 */
import { findLayout, layoutIds, THEMES, themeById } from '../layouts';
import { fillLayoutMeasured, type Measure } from '../layouts/fill';
import type { FillOk, FillResult, Layout, SizeKey, SlotSpec } from '../layouts/types';
import type { Board, DesignElement, DesignNode, FillRecord } from '../types';
import { capacityAt, MAX_STEPS } from '../layouts/scale';

export interface FillArgs {
  layout: string;
  theme: string;
  size?: SizeKey;
  content: Record<string, unknown>;
}

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Fills a layout with words. Pure apart from the optional measure, which draws the board to find words that overflow. */
export async function fillBoardContent(args: FillArgs, measure?: Measure): Promise<FillResult> {
  const layout = findLayout(args.layout);
  if (!layout) return { ok: false, layout: args.layout, errors: [`There is no layout "${args.layout}". Use one of: ${layoutIds().join(', ')}.`] };
  if (!themeById(args.theme)) return { ok: false, layout: layout.id, errors: [`There is no theme "${args.theme}". Use one of: ${THEMES.map((t) => t.id).join(', ')}.`] };
  const content = args.content && typeof args.content === 'object' ? args.content : {};
  const result = await fillLayoutMeasured(layout.id, { theme: args.theme, size: args.size, content }, measure ?? (async () => []));
  if (!result.ok) return result;
  return { ...result, root: tagSlots(result.root, layout, content) };
}

/** One line per slot, with its limit and what it is for: what a model needs to write the words for one board. */
export function describeLayout(layoutId: string): string {
  const layout = findLayout(layoutId);
  if (!layout) return `There is no layout "${layoutId}".`;
  const lines = [`${layout.id} (${layout.purpose}). Sizes: ${layout.sizes.join(', ')}; default ${layout.defaultSize}.`];
  for (const slot of layout.slots) lines.push(`- ${slot.name} (${slot.required ? 'required' : 'optional'}): ${slotHelp(slot)}`);
  return lines.join('\n');
}

function slotHelp(slot: SlotSpec): string {
  const what = slot.hint ? `${slot.hint}. ` : '';
  switch (slot.kind) {
    case 'text': return `${what}Text, up to ${capacityAt(slot.max, MAX_STEPS)} characters.`;
    case 'list': return `${what}A list of ${slot.items[0]} to ${slot.items[1]} text items, up to ${capacityAt(slot.max, MAX_STEPS)} characters each.`;
    case 'figure': return `${what}${slot.items ? `${slot.items[0]} to ${slot.items[1]} figures` : 'One figure'}, each {value, label}; value up to ${capacityAt(slot.max, MAX_STEPS)} characters, label up to ${slot.labelMax}.`;
    case 'picture': return `${what}The id of a picture in the design, and alt text.`;
    case 'chart': return `${what}A chart {kind: bars|line|donut, labels, values}, ${slot.points[0]} to ${slot.points[1]} points.`;
    case 'table': return `${what}A table {columns, rows}, ${slot.columns[0]} to ${slot.columns[1]} columns and ${slot.rows[0]} to ${slot.rows[1]} rows.`;
  }
}

function textOf(n: DesignNode): string {
  return 'text' in n ? n.text : n.children.map(textOf).join(' ');
}

/** Names the element that shows each text slot's words after the slot. The deepest element holding exactly those words wins. */
export function tagSlots(root: DesignElement, layout: Layout, content: Record<string, unknown>): DesignElement {
  const out = structuredClone(root);
  for (const slot of layout.slots) {
    if (slot.kind !== 'text') continue;
    const value = content[slot.name];
    if (typeof value !== 'string') continue;
    const want = norm(value);
    if (!want) continue;
    const tag = (el: DesignElement): boolean => {
      for (const child of el.children) if ('tag' in child && tag(child)) return true;
      if (norm(textOf(el)) === want && !el.name) {
        el.name = slot.name;
        return true;
      }
      return false;
    };
    tag(out);
  }
  return out;
}

/** The board a filled layout makes: its size and kind from the library, the words kept in the record. */
export function boardFromFill(filled: FillOk, o: { id: string; name: string; page: string; x: number; y: number; record: FillRecord }): Board {
  return {
    id: o.id,
    name: o.name,
    page: o.page,
    kind: filled.kind,
    x: o.x,
    y: o.y,
    w: filled.w,
    h: filled.h,
    ...(filled.fluid ? { fluid: true } : {}),
    root: filled.root,
    fill: o.record,
  };
}

/** The words a layout board shows now. Text slots are read from the board, so hand edits win; the rest comes from the record. */
export function contentOfBoard(board: Board): FillRecord | undefined {
  const record = board.fill;
  if (!record) return undefined;
  const layout = findLayout(record.layout);
  if (!layout) return record;
  const content: Record<string, unknown> = { ...record.content };
  const find = (el: DesignElement, name: string): DesignElement | undefined => {
    if (el.name === name) return el;
    for (const child of el.children) {
      if ('tag' in child) {
        const hit = find(child, name);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  for (const slot of layout.slots) {
    if (slot.kind !== 'text') continue;
    const el = find(board.root, slot.name);
    // An element the person removed keeps the recorded words: the switch then shows the words again, not a gap.
    if (el) content[slot.name] = norm(textOf(el));
  }
  return { ...record, content };
}

/**
 * Moves a board's words to another layout. Words keep their slot name when the new layout has it. Other words fill the new
 * layout's empty required text slots, in the order the old layout had them, then an empty optional slot with the same role and
 * room for them. What no slot can take is reported, not dropped silently.
 */
export function remapContent(content: Record<string, unknown>, from: Layout, to: Layout): { content: Record<string, unknown>; moved: string[]; left: string[] } {
  const out: Record<string, unknown> = {};
  const names = new Set(to.slots.map((s) => s.name));
  for (const [key, value] of Object.entries(content)) if (names.has(key)) out[key] = value;
  // Words that can be said in one line: text as it is, a list or figures joined. Pictures, charts and tables stay where they are.
  const words = (slot: SlotSpec): string | undefined => {
    const v = content[slot.name];
    if (slot.kind === 'text') return typeof v === 'string' && v.trim() ? v : undefined;
    if (slot.kind === 'list' && Array.isArray(v)) return v.length ? v.join('. ') : undefined;
    if (slot.kind === 'figure') {
      const figures = (Array.isArray(v) ? v : [v]) as Array<{ value?: unknown; label?: unknown }>;
      const said = figures.filter((f) => f && typeof f.value === 'string').map((f) => `${f.value} ${typeof f.label === 'string' ? f.label : ''}`.trim());
      return said.length ? said.join('. ') : undefined;
    }
    return undefined;
  };
  const spare = from.slots.filter((s) => !names.has(s.name) && words(s) !== undefined);
  const moved: string[] = [];
  for (const slot of to.slots) {
    if (slot.kind !== 'text' || !slot.required || out[slot.name] !== undefined) continue;
    const source = spare.shift();
    if (!source) break;
    out[slot.name] = words(source);
    moved.push(`${source.name} to ${slot.name}`);
  }
  for (const slot of to.slots) {
    if (slot.kind !== 'text' || slot.choices || out[slot.name] !== undefined) continue;
    const at = spare.findIndex((s) => s.kind === 'text' && s.role !== undefined && s.role === slot.role && (words(s)?.length ?? 0) <= slot.max);
    if (at < 0) continue;
    const [source] = spare.splice(at, 1);
    out[slot.name] = words(source!);
    moved.push(`${source!.name} to ${slot.name}`);
  }
  const left = [...spare.map((s) => s.name), ...Object.keys(content).filter((k) => !names.has(k) && !from.slots.some((s) => s.name === k))];
  return { content: out, moved, left };
}
