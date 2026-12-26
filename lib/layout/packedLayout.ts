import type { Diagram, IRGroup } from '../ir/types';
import { layout, type LayoutRect, type LayoutResult } from './elk';

/** Room between groups, wide enough for several lines to run side by side. */
const GROUP_GAP = 64;
const INNER_GAP = 36;
/** Screens are wider than tall. */
const ASPECT = 1.5;

/** Below this a layered layout reads better, because it shows the order of the steps. */
const FEWEST_NODES = 60;
const FEWEST_GROUPS = 5;
/** The packed drawing has to be this much smaller to be worth giving up the layered one. */
const WORTH_IT = 0.6;

interface Block {
  width: number;
  height: number;
  /** Everything in the block, from its own corner. */
  nodes: Map<string, LayoutRect>;
  groups: Map<string, LayoutRect>;
}

const area = (box: { width: number; height: number }) => box.width * box.height;

export function mayPack(diagram: Diagram): boolean {
  return !diagram.sequence && diagram.nodes.length >= FEWEST_NODES && diagram.roots.filter((id) => diagram.groups.some((group) => group.id === id)).length >= FEWEST_GROUPS;
}

export function packedIsBetter(packed: LayoutResult, layered: LayoutResult): boolean {
  return area(packed.bbox) < area(layered.bbox) * WORTH_IT;
}

/**
 * Sets blocks out in columns, top to bottom and then left to right, in the order they are written. Every column count is
 * tried, and the one whose drawing shows largest on a screen wins.
 */
function pack(blocks: Block[], gap: number): Block {
  let best: { width: number; height: number; at: Array<{ x: number; y: number }> } | null = null;
  const show = (box: { width: number; height: number }) => Math.max(box.width / ASPECT, box.height);
  const heights = new Set<number>();
  // A column is closed at a height that some run of blocks reaches exactly; no other height can give a different result.
  for (let from = 0; from < blocks.length; from++) for (let to = from, sum = -gap; to < blocks.length; to++) heights.add((sum += blocks[to]!.height + gap));
  for (const limit of heights) {
    const at: Array<{ x: number; y: number }> = [];
    let x = 0;
    let y = 0;
    let column = 0;
    let height = 0;
    for (const block of blocks) {
      if (y > 0 && y + block.height > limit) {
        x += column + gap;
        y = 0;
        column = 0;
      }
      at.push({ x, y });
      column = Math.max(column, block.width);
      height = Math.max(height, y + block.height);
      y += block.height + gap;
    }
    const tried = { width: x + column, height, at };
    if (!best || show(tried) < show(best)) best = tried;
  }
  const out: Block = { width: best?.width ?? 0, height: best?.height ?? 0, nodes: new Map(), groups: new Map() };
  blocks.forEach((block, index) => place(out, block, best!.at[index]!.x, best!.at[index]!.y));
  return out;
}

function place(into: Block, block: Block, x: number, y: number): void {
  for (const [id, rect] of block.nodes) into.nodes.set(id, { ...rect, x: rect.x + x, y: rect.y + y });
  for (const [id, rect] of block.groups) into.groups.set(id, { ...rect, x: rect.x + x, y: rect.y + y });
}

/**
 * A map instead of a flow, for diagrams with many lines between groups. A layered layout gives each of those lines its
 * own share of the page, so 176 boxes came out 9,500 units square, nearly all of it empty. Here each innermost group is
 * laid out by itself and the groups are packed together; the renderer then draws the lines around the boxes.
 */
export async function layoutPacked(diagram: Diagram): Promise<LayoutResult> {
  const groups = new Map(diagram.groups.map((group) => [group.id, group]));
  const nodes = new Map(diagram.nodes.map((node) => [node.id, node]));

  // One at a time: they share one ELK worker.
  async function blocksOf(ids: string[], inside: IRGroup | null): Promise<Block[]> {
    const loose = ids.filter((id) => nodes.has(id));
    const blocks: Block[] = [];
    for (const id of ids) {
      const group = groups.get(id);
      if (group) blocks.push(await blockOf(group));
    }
    if (loose.length) blocks.push(await alone(loose, null, inside));
    return blocks;
  }

  async function alone(ids: string[], group: IRGroup | null, parent: IRGroup | null = null): Promise<Block> {
    const members = new Set(ids);
    const laid = await layout({
      ...diagram,
      roots: group ? [group.id] : ids,
      groups: group ? [{ ...group, parentId: null }] : [],
      nodes: ids.map((id) => ({ ...nodes.get(id)!, parentId: group?.id ?? parent?.id ?? null })),
      edges: diagram.edges.filter((edge) => members.has(edge.source) && members.has(edge.target)),
    });
    const block: Block = { width: laid.bbox.width, height: laid.bbox.height, nodes: new Map(), groups: new Map() };
    place(block, { ...block, nodes: laid.nodes, groups: laid.groups }, -laid.bbox.x, -laid.bbox.y);
    return block;
  }

  async function blockOf(group: IRGroup): Promise<Block> {
    if (!group.children.length || group.children.every((id) => nodes.has(id))) return alone(group.children, group);
    const inner = pack(await blocksOf(group.children, group), INNER_GAP);
    const top = group.padding + 18;
    const block: Block = { width: inner.width + group.padding * 2, height: inner.height + top + group.padding, nodes: new Map(), groups: new Map() };
    place(block, inner, group.padding, top);
    block.groups.set(group.id, { x: 0, y: 0, width: block.width, height: block.height });
    return block;
  }

  const whole = pack(await blocksOf(diagram.roots, null), GROUP_GAP);
  return { nodes: whole.nodes, groups: whole.groups, edges: new Map(), bbox: { x: 0, y: 0, width: whole.width, height: whole.height } };
}
