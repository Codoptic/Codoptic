/**
 * Places each block of a slide or poster on the page. The slide writer and the checks both read these boxes, so a
 * check tests the same geometry that is written. Sizes are inches on a 16:9 page (13.333 x 7.5).
 */
import type { Block, Page, PosterFormat, SlideLayout } from './model';
import type { Theme } from './themes';

export const SLIDE_W = 13.333;
export const SLIDE_H = 7.5;

export const SLIDE_LAYOUTS: SlideLayout[] = [
  'title', 'section', 'statement', 'content', 'two-column', 'picture-text', 'stat', 'three-figures',
  'comparison', 'timeline', 'process', 'table', 'chart', 'quote', 'closing',
];

/** Which colour a box is drawn in. `onAccent` is used on a filled panel. */
export type Tone = 'ink' | 'muted' | 'accent' | 'onAccent';

export interface Box {
  /** `panel` is a filled shape behind text; it is never checked for overlap with the text on it. */
  role: 'title' | 'text' | 'chart' | 'table' | 'image' | 'stat' | 'quote' | 'bullets' | 'panel' | 'kicker' | 'step';
  block?: number;
  x: number;
  y: number;
  w: number;
  h: number;
  size: number;
  text: string;
  tone?: Tone;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
}

/** Picks a layout from the content. A page may name its own. The same layout never runs three pages in a row. */
export function chooseLayout(page: Page, index: number, previous: SlideLayout[] = []): SlideLayout {
  if (page.layout) return page.layout;
  const types = page.blocks.map((b) => b.type);
  const stats = types.filter((t) => t === 'stat').length;
  const headings = types.filter((t) => t === 'heading').length;
  const onlyText = types.every((t) => t === 'text' || t === 'heading');
  let pick: SlideLayout = 'content';
  if (types.length === 0) pick = 'section';
  else if (index === 0 && onlyText) pick = 'title';
  else if (types.includes('chart')) pick = 'chart';
  else if (types.includes('table')) pick = 'table';
  else if (types.includes('quote')) pick = 'quote';
  else if (stats === 3) pick = 'three-figures';
  else if (stats >= 1) pick = 'stat';
  else if (types.includes('image') && types.some((t) => t === 'text' || t === 'bullets')) pick = 'picture-text';
  else if (headings >= 2 && types.includes('bullets')) pick = 'comparison';
  else if (types.length >= 2 && types.includes('bullets') && types.includes('text')) pick = 'two-column';
  else if (types.length === 1 && types[0] === 'text') pick = 'statement';
  // Rotate away from a repeat: a page never copies the layout of the two before it.
  const alternates: SlideLayout[] = ['content', 'two-column', 'statement', 'process', 'timeline', 'picture-text', 'section'];
  let guard = 0;
  while (previous.length >= 2 && previous[previous.length - 1] === pick && previous[previous.length - 2] === pick && guard < alternates.length) {
    pick = alternates[guard % alternates.length] ?? 'content';
    guard++;
  }
  return pick;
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
  if (block.type === 'table') return theme.scale.body;
  if (block.type === 'bullets') return theme.scale.body + 8;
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
export function pageBoxes(page: Page, index: number, theme: Theme, slideW = SLIDE_W, slideH = SLIDE_H, previous: SlideLayout[] = []): { layout: SlideLayout; boxes: Box[] } {
  const layout = chooseLayout(page, index, previous);
  const m = theme.margin;
  const W = slideW - 2 * m;
  const bottom = slideH - m;
  const boxes: Box[] = [];
  const all: [Block, number][] = page.blocks.map((b, i) => [b, i]);
  const titleText = page.title ?? '';
  const titleBox = (y: number, h: number, size: number): Box => ({ role: 'title', x: m, y, w: W, h, size, text: titleText });
  const ofType = (t: Block['type']) => all.filter(([b]) => b.type === t);
  const rest = (...types: Block['type'][]) => all.filter(([b]) => !types.includes(b.type));
  const half = (W - 0.4) / 2;
  const headingSize = theme.scale.title;

  switch (layout) {
    case 'title': {
      // The cover treatment belongs to the theme: a coloured side panel, a top band, or plain type. No accent rules.
      const panelW = slideW * 0.3;
      const coverX = theme.cover === 'panel' ? panelW + m : m;
      const coverW = theme.cover === 'panel' ? slideW - panelW - 2 * m : W;
      if (theme.cover === 'panel') boxes.push({ role: 'panel', x: 0, y: 0, w: panelW, h: slideH, size: 0, text: '', tone: 'accent' });
      if (theme.cover === 'band') boxes.push({ role: 'panel', x: 0, y: 0, w: slideW, h: 0.9, size: 0, text: '', tone: 'accent' });
      boxes.push({ role: 'title', x: coverX, y: 2.2, w: coverW, h: 1.9, size: theme.scale.display, text: titleText, tone: 'ink', bold: true });
      boxes.push(...stack(all, coverX, 4.3, coverW, bottom, theme));
      break;
    }
    case 'section':
      boxes.push({ role: 'panel', x: 0, y: 0, w: slideW, h: slideH, size: 0, text: '', tone: 'accent' });
      boxes.push({ role: 'title', x: m + 0.6, y: 2.6, w: W - 1.2, h: 2.2, size: theme.scale.display, text: titleText, tone: 'onAccent', bold: true, align: 'center' });
      if (all.length) boxes.push(...stack(all, m + 1.6, 5.0, W - 3.2, bottom, theme).map((b) => ({ ...b, tone: 'onAccent' as Tone, align: 'center' as const })));
      break;
    case 'statement': {
      const sentence = page.blocks[0]?.type === 'text' ? page.blocks[0].text : titleText;
      boxes.push({ role: 'title', x: m + 0.4, y: 1.6, w: W - 0.8, h: 4.0, size: theme.scale.display + 14, text: sentence, tone: 'ink', bold: true, align: 'left' });
      break;
    }
    case 'closing':
      boxes.push({ role: 'panel', x: 0, y: slideH - 2.4, w: slideW, h: 2.4, size: 0, text: '', tone: 'accent' });
      boxes.push({ role: 'title', x: m, y: 1.8, w: W, h: 2.0, size: theme.scale.display, text: titleText, tone: 'ink', bold: true });
      boxes.push(...stack(all, m, 4.2, W, slideH - 2.6, theme));
      break;
    case 'two-column':
      boxes.push(titleBox(m, 1.2, headingSize));
      boxes.push(...stack(all.slice(0, 1), m, 2.0, half, bottom, theme));
      boxes.push(...stack(all.slice(1), m + half + 0.4, 2.0, half, bottom, theme));
      break;
    case 'picture-text':
      boxes.push(titleBox(m, 1.2, headingSize));
      boxes.push(...stack(ofType('image'), m, 2.0, half, bottom, theme));
      boxes.push(...stack(rest('image'), m + half + 0.4, 2.0, half, bottom, theme));
      break;
    case 'stat': {
      boxes.push(titleBox(m, 1.2, headingSize));
      const stats = ofType('stat');
      const cardW = stats.length ? (W - 0.3 * (stats.length - 1)) / stats.length : W;
      stats.forEach(([block, index], i) => {
        boxes.push({ role: 'stat', block: index, x: m + i * (cardW + 0.3), y: 2.2, w: cardW, h: 2.6, size: theme.scale.title + 6, text: blockText(block) });
      });
      boxes.push(...stack(rest('stat'), m, 5.2, W, bottom, theme));
      break;
    }
    case 'three-figures': {
      boxes.push(titleBox(m, 1.2, headingSize));
      const stats = ofType('stat');
      const cardW = (W - 0.6) / 3;
      stats.slice(0, 3).forEach(([block, index], i) => {
        boxes.push({ role: 'stat', block: index, x: m + i * (cardW + 0.3), y: 2.4, w: cardW, h: 2.8, size: theme.scale.title + 8, text: blockText(block) });
      });
      boxes.push(...stack(rest('stat'), m, 5.6, W, bottom, theme));
      break;
    }
    case 'comparison': {
      boxes.push(titleBox(m, 1.2, headingSize));
      const heads = ofType('heading');
      const lists = ofType('bullets');
      heads.slice(0, 2).forEach(([block, index], i) => {
        boxes.push({ role: 'kicker', block: index, x: m + i * (half + 0.4), y: 2.0, w: half, h: 0.6, size: theme.scale.heading, text: blockText(block), tone: 'accent', bold: true });
      });
      lists.slice(0, 2).forEach(([block, index], i) => {
        boxes.push(...stack([[block, index]], m + i * (half + 0.4), 2.8, half, bottom, theme));
      });
      break;
    }
    case 'timeline':
    case 'process': {
      boxes.push(titleBox(m, 1.2, headingSize));
      const items: [Block, number][] = all
        .filter(([b]) => b.type === 'stat' || b.type === 'bullets' || b.type === 'text')
        .flatMap(([b, i]): [Block, number][] => (b.type === 'bullets' ? b.items.map((t): [Block, number] => [{ type: 'text', text: t }, i]) : [[b, i]]));
      const count = Math.max(1, Math.min(items.length, 5));
      const cellW = (W - 0.3 * (count - 1)) / count;
      items.slice(0, count).forEach(([block, index], i) => {
        const x = m + i * (cellW + 0.3);
        boxes.push({ role: 'step', block: index, x, y: 2.4, w: cellW, h: 0.12, size: 0, text: '', tone: 'accent' });
        const isStat = block.type === 'stat';
        const text = block.type === 'stat' ? `${block.value}\n${block.label}` : block.type === 'text' ? block.text : '';
        boxes.push({ role: isStat ? 'stat' : 'text', block: index, x, y: 2.7, w: cellW, h: 2.6, size: isStat ? theme.scale.title : theme.scale.body, text, tone: 'ink' });
      });
      break;
    }
    case 'quote':
      boxes.push(...stack(all, m + 0.8, 2.0, W - 1.6, bottom, theme));
      break;
    case 'table':
    case 'chart':
      boxes.push(titleBox(m, 1.2, headingSize));
      boxes.push(...stack(all, m, 2.0, W, bottom, theme));
      break;
    case 'content':
    default:
      boxes.push(titleBox(m, 1.2, headingSize));
      boxes.push(...stack(all, m, 2.0, W, bottom, theme));
      break;
  }
  return { layout, boxes };
}

/** Finds boxes that spill past the page, or text that needs more height than its box has. */
export function boxProblems(boxes: Box[], slideW = SLIDE_W, slideH = SLIDE_H): { kind: 'outside' | 'overflow' | 'overlap'; detail: string }[] {
  const problems: { kind: 'outside' | 'overflow' | 'overlap'; detail: string }[] = [];
  boxes.forEach((b, i) => {
    if (b.x < 0 || b.y < 0 || b.x + b.w > slideW + 1e-6 || b.y + b.h > slideH + 1e-6) problems.push({ kind: 'outside', detail: `${b.role} box ${i}` });
    if (b.role === 'panel' || b.role === 'step') return;
    const needed = textHeight(b.text, b.w, b.size) + 0.05;
    if (b.role !== 'table' && b.role !== 'chart' && b.role !== 'image' && needed > b.h + 0.1)
      problems.push({ kind: 'overflow', detail: `${b.role} text needs ${needed.toFixed(2)} in, box has ${b.h.toFixed(2)} in` });
  });
  const real = boxes.filter((b) => b.role !== 'panel' && b.role !== 'step');
  for (let i = 0; i < real.length; i++)
    for (let j = i + 1; j < real.length; j++) {
      const a = real[i]!;
      const c = real[j]!;
      const hit = a.x < c.x + c.w && c.x < a.x + a.w && a.y < c.y + c.h && c.y < a.y + a.h;
      if (hit) problems.push({ kind: 'overlap', detail: `${a.role} box ${i} and ${c.role} box ${j}` });
    }
  return problems;
}

/** Paper sizes in inches, portrait width by height. Landscape swaps them. Text scales with the short side. */
export function posterSize(format: PosterFormat): { w: number; h: number; scale: number } {
  const base = format.size === 'A3' ? { w: 11.69, h: 16.54 } : format.size === 'square' ? { w: 11, h: 11 } : { w: 8.27, h: 11.69 };
  const landscape = format.orientation === 'landscape' && format.size !== 'square';
  const w = landscape ? base.h : base.w;
  const h = landscape ? base.w : base.h;
  return { w, h, scale: Math.min(w, h) / 8.27 };
}

/** Boxes for a poster: a large title as the focal point, one picture slot, the text, and a date and place band. */
export function posterBoxes(page: Page, theme: Theme, format: PosterFormat): { w: number; h: number; boxes: Box[] } {
  const { w, h, scale } = posterSize(format);
  const m = 0.8;
  const W = w - 2 * m;
  const bandH = format.date || format.place ? 1.5 : 0;
  const bandY = h - bandH;
  const boxes: Box[] = [];
  const titleText = page.title ?? '';
  const titleSize = Math.round(theme.scale.display * scale * 0.9);
  const titleH = Math.max(1.5, textHeight(titleText, W, titleSize) + 0.2);
  boxes.push({ role: 'title', x: m, y: m, w: W, h: titleH, size: titleSize, text: titleText, tone: 'ink', bold: true });
  let y = m + titleH + 0.3;
  const all: [Block, number][] = page.blocks.map((b, i) => [b, i]);
  const pictures = all.filter(([b]) => b.type === 'image');
  if (pictures.length) {
    const slotH = Math.max(2, (bandY - y - 2.2) * 0.6);
    pictures.slice(0, 1).forEach(([block, index]) => boxes.push({ role: 'image', block: index, x: m, y, w: W, h: slotH, size: 0, text: block.type === 'image' ? block.alt : '' }));
    y += slotH + 0.3;
  }
  const body = all.filter(([b]) => b.type !== 'image');
  for (const [block, index] of body) {
    const size = Math.round((block.type === 'bullets' ? theme.scale.body + 6 : theme.scale.body + 2) * scale);
    const text = block.type === 'bullets' ? block.items.join('\n') : block.type === 'text' || block.type === 'quote' ? block.text : block.type === 'heading' ? block.text : blockText(block);
    const bh = textHeight(text, W, size) + 0.2;
    boxes.push({ role: block.type === 'heading' ? 'title' : block.type === 'bullets' ? 'bullets' : 'text', block: index, x: m, y, w: W, h: bh, size, text, tone: 'ink' });
    y += bh + 0.2;
  }
  if (bandH) {
    boxes.push({ role: 'panel', x: 0, y: bandY, w, h: bandH, size: 0, text: '', tone: 'accent' });
    const bandSize = Math.round(theme.scale.body * scale);
    const bandTextH = bandH - 0.5;
    if (format.date) boxes.push({ role: 'kicker', x: m, y: bandY + 0.25, w: W * 0.5, h: bandTextH, size: bandSize, text: format.date, tone: 'onAccent', bold: true });
    if (format.place) boxes.push({ role: 'kicker', x: m + W * 0.5, y: bandY + 0.25, w: W * 0.5, h: bandTextH, size: bandSize, text: format.place, tone: 'onAccent', align: 'right' });
  }
  return { w, h, boxes };
}
