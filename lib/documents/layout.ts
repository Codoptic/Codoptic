/**
 * Places each block of a slide or poster on the page. The slide writer and the checks both read these boxes, so a
 * check tests the same geometry that is written. Sizes are inches on a 16:9 page (13.333 x 7.5).
 */
import type { Block, Page, SlideLayout } from './model';
import type { Theme } from './themes';

export const SLIDE_W = 13.333;
export const SLIDE_H = 7.5;

export interface Box {
  role: 'title' | 'text' | 'chart' | 'table' | 'image' | 'stat' | 'quote' | 'bullets';
  block?: number;
  x: number;
  y: number;
  w: number;
  h: number;
  size: number;
  text: string;
}

/** Picks a layout from the content when the page does not name one. */
export function chooseLayout(page: Page, index: number): SlideLayout {
  if (page.layout) return page.layout;
  const types = page.blocks.map((b) => b.type);
  if (index === 0 && types.every((t) => t === 'text' || t === 'heading')) return 'title';
  if (types.includes('chart')) return 'chart';
  if (types.includes('table')) return 'table';
  if (types.includes('stat')) return 'stat';
  if (types.includes('quote')) return 'quote';
  if (types.length >= 2 && types.includes('bullets') && types.includes('image')) return 'two-column';
  return 'content';
}

/** Rough height in inches of a text run: average glyph is 0.52 em wide, line height 1.2 em. */
export function textHeight(text: string, widthIn: number, sizePt: number): number {
  const charsPerLine = Math.max(1, Math.floor((widthIn * 72) / (sizePt * 0.52)));
  const lines = text.split('\n').reduce((n, para) => n + Math.max(1, Math.ceil(para.length / charsPerLine)), 0);
  return (lines * sizePt * 1.2) / 72;
}

function blockText(block: Block): string {
  switch (block.type) {
    case 'heading':
    case 'text':
    case 'quote':
      return block.text;
    case 'bullets':
      return block.items.join('\n');
    case 'stat':
      return `${block.value}\n${block.label}`;
    case 'table':
      return [block.header.join(' '), ...block.rows.map((r) => r.join(' '))].join('\n');
    case 'chart':
      return block.title ?? '';
    case 'image':
      return block.alt;
  }
}

function blockSize(block: Block, theme: Theme): number {
  if (block.type === 'heading') return theme.scale.heading;
  if (block.type === 'quote') return theme.scale.heading + 4;
  if (block.type === 'stat') return theme.scale.display;
  if (block.type === 'table') return theme.scale.body - 2;
  if (block.type === 'bullets') return theme.scale.body + 4;
  return theme.scale.body;
}

/** Stacks blocks down a region. Each box keeps the index of its block in the page, so writers find the right block. */
function stack(items: [Block, number][], x: number, y: number, w: number, bottom: number, theme: Theme): Box[] {
  const out: Box[] = [];
  let cursor = y;
  for (const [block, index] of items) {
    const size = blockSize(block, theme);
    const text = blockText(block);
    const gap = 0.18;
    let h: number;
    if (block.type === 'chart') h = Math.max(3.2, bottom - cursor - gap);
    else if (block.type === 'image') h = Math.max(1.5, (block.width ?? 4) * 0.56);
    else if (block.type === 'table') h = Math.max(0.5, (block.rows.length + 1) * 0.42);
    else if (block.type === 'stat') h = textHeight(text, w, size) + 0.2;
    else h = textHeight(text, w - (block.type === 'bullets' ? 0.35 : 0), size) + 0.1;
    const role: Box['role'] = block.type === 'heading' ? 'title' : block.type === 'stat' ? 'stat' : block.type === 'quote' ? 'quote' : block.type === 'bullets' ? 'bullets' : (block.type as Box['role']);
    out.push({ role, block: index, x, y: cursor, w, h, size, text });
    cursor += h + gap;
  }
  return out;
}

/** Boxes for one page. The result is the same for the writer and the checks. */
export function pageBoxes(page: Page, index: number, theme: Theme, slideW = SLIDE_W, slideH = SLIDE_H): { layout: SlideLayout; boxes: Box[] } {
  const layout = chooseLayout(page, index);
  const m = theme.margin;
  const W = slideW - 2 * m;
  const bottom = slideH - m;
  const boxes: Box[] = [];
  const all: [Block, number][] = page.blocks.map((b, i) => [b, i]);
  const titleText = page.title ?? '';
  const titleBox = (y: number, h: number, size: number): Box => ({ role: 'title', x: m, y, w: W, h, size, text: titleText });

  if (layout === 'title') {
    boxes.push({ role: 'title', x: m, y: 2.2, w: W, h: 1.9, size: theme.scale.display, text: titleText });
    boxes.push(...stack(all, m, 4.3, W, bottom, theme));
  } else if (layout === 'two-column') {
    const half = (W - 0.4) / 2;
    boxes.push(titleBox(m, 1.2, theme.scale.title));
    const [first, ...rest] = all;
    boxes.push(...stack(first ? [first] : [], m, 2.0, half, bottom, theme));
    boxes.push(...stack(rest, m + half + 0.4, 2.0, half, bottom, theme));
  } else if (layout === 'stat') {
    boxes.push(titleBox(m, 1.2, theme.scale.title));
    const stats = all.filter(([b]) => b.type === 'stat');
    const cardW = stats.length ? (W - 0.3 * (stats.length - 1)) / stats.length : W;
    stats.forEach(([block, index], i) => {
      boxes.push({ role: 'stat', block: index, x: m + i * (cardW + 0.3), y: 2.2, w: cardW, h: 2.6, size: theme.scale.title + 6, text: blockText(block) });
    });
    boxes.push(...stack(all.filter(([b]) => b.type !== 'stat'), m, 5.2, W, bottom, theme));
  } else if (layout === 'quote') {
    boxes.push(...stack(all, m + 0.8, 2.0, W - 1.6, bottom, theme));
  } else {
    boxes.push(titleBox(m, 1.2, theme.scale.title));
    boxes.push(...stack(all, m, 2.0, W, bottom, theme));
  }
  return { layout, boxes };
}

/** Finds boxes that spill past the page, or text that needs more height than its box has. */
export function boxProblems(boxes: Box[], slideW = SLIDE_W, slideH = SLIDE_H): { kind: 'outside' | 'overflow' | 'overlap'; detail: string }[] {
  const problems: { kind: 'outside' | 'overflow' | 'overlap'; detail: string }[] = [];
  boxes.forEach((b, i) => {
    if (b.x < 0 || b.y < 0 || b.x + b.w > slideW + 1e-6 || b.y + b.h > slideH + 1e-6) problems.push({ kind: 'outside', detail: `${b.role} box ${i}` });
    const needed = textHeight(b.text, b.w, b.size) + 0.05;
    if (b.role !== 'table' && b.role !== 'chart' && b.role !== 'image' && needed > b.h + 0.1)
      problems.push({ kind: 'overflow', detail: `${b.role} text needs ${needed.toFixed(2)} in, box has ${b.h.toFixed(2)} in` });
  });
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const c = boxes[j]!;
      const hit = a.x < c.x + c.w && c.x < a.x + a.w && a.y < c.y + c.h && c.y < a.y + a.h;
      if (hit) problems.push({ kind: 'overlap', detail: `${a.role} box ${i} and ${c.role} box ${j}` });
    }
  return problems;
}
