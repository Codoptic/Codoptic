/**
 * Places each block of a slide or poster on the page. The slide writer and the checks both read these boxes, so a
 * check tests the same geometry that is written. Sizes are inches on a 16:9 page (13.333 x 7.5).
 *
 * Composition rules, each tested on these boxes: a title line of clear space under every title; the title at the same
 * height on every content slide; content that covers at least 60% of the body height (words grow, or the page becomes
 * a row of points); figures at 60 pt or more; a footer with the page number and an optional source line.
 */
import type { Block, Page, PosterFormat, SlideLayout } from './model';
import type { Theme } from './themes';
import { whenWhere } from './whenWhere';

export const SLIDE_W = 13.333;
export const SLIDE_H = 7.5;
export const TITLE_BOX_H = 1.2;
export const FIGURE_SIZE = 60;
export const FILL_TARGET = 0.6;

export const SLIDE_LAYOUTS: SlideLayout[] = [
  'title', 'section', 'statement', 'content', 'points', 'two-column', 'picture-text', 'stat', 'three-figures',
  'comparison', 'timeline', 'process', 'table', 'chart', 'quote', 'closing',
];

/** Which colour a box is drawn in. `onAccent` is used on a filled panel. */
export type Tone = 'ink' | 'muted' | 'accent' | 'onAccent';

export interface Box {
  /** `panel` is a filled shape behind text; it is never checked for overlap with the text on it. */
  role: 'title' | 'text' | 'chart' | 'table' | 'image' | 'stat' | 'quote' | 'bullets' | 'panel' | 'kicker' | 'step' | 'point' | 'footer';
  block?: number;
  x: number;
  y: number;
  w: number;
  h: number;
  size: number;
  text: string;
  /** A point's number, drawn large above its text. */
  num?: string;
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

/** A conservative average glyph width in em, bold serif or sans. Words wrap whole, as a renderer wraps them. */
export const GLYPH_EM = 0.6;

/** The same for a poster's title and date line: short, bold and mostly capitals, so wider. "Open Day" in a bold serif is 0.62. */
const TITLE_EM = 0.68;

/** Lines a run of text takes when its words wrap whole across the width. */
export function wrappedLines(text: string, widthIn: number, sizePt: number, em = GLYPH_EM): number {
  const perLine = Math.max(1, Math.floor((widthIn * 72) / (sizePt * em)));
  let lines = 0;
  for (const para of text.split('\n')) {
    lines++;
    let cur = 0;
    for (const word of para.split(/\s+/).filter(Boolean)) {
      // A word longer than a line breaks across lines.
      if (word.length > perLine) {
        if (cur > 0) lines++;
        const parts = Math.ceil(word.length / perLine);
        lines += parts - 1;
        cur = word.length - (parts - 1) * perLine;
        continue;
      }
      if (cur === 0) cur = word.length;
      else if (cur + 1 + word.length <= perLine) cur += 1 + word.length;
      else {
        lines++;
        cur = word.length;
      }
    }
  }
  return lines;
}

/** Height in inches of a text run at its wrapped lines: line height 1.2 em. */
export function textHeight(text: string, widthIn: number, sizePt: number, em = GLYPH_EM): number {
  return (wrappedLines(text, widthIn, sizePt, em) * sizePt * 1.2) / 72;
}

/** The space one title line takes, in inches: the clear gap kept under every title. */
export function titleLine(theme: Theme): number {
  return (theme.scale.title * 1.2) / 72;
}

/** Where content starts on a page with a title: below the title box and one title line of clear space. */
export function bodyTopFor(theme: Theme): number {
  return theme.margin + TITLE_BOX_H + titleLine(theme) + 0.05;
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
    case 'columns':
      return block.cells.flat().map(blockText).join('\n');
  }
}

function blockSize(block: Block, theme: Theme): number {
  if (block.type === 'heading') return theme.scale.heading;
  if (block.type === 'quote') return theme.scale.title + 6;
  if (block.type === 'stat') return FIGURE_SIZE;
  if (block.type === 'table') return block.rows.length <= 5 ? theme.scale.body + 2 : theme.scale.body;
  if (block.type === 'bullets') return theme.scale.body + 8;
  return theme.scale.body;
}

/**
 * Stacks blocks down a region. `grow` scales the words; `minSize` is the smallest a word may be. Each box keeps the
 * index of its block in the page, so writers find the right block.
 */
function stack(items: [Block, number][], x: number, y: number, w: number, bottom: number, theme: Theme, grow = 1, minSize = 0): Box[] {
  const out: Box[] = [];
  let cursor = y;
  for (const [block, index] of items) {
    const grows = block.type === 'bullets' || block.type === 'text' || block.type === 'heading' || block.type === 'quote';
    const size = Math.max(minSize, grows ? Math.round(blockSize(block, theme) * grow) : blockSize(block, theme));
    const text = blockText(block);
    const gap = 0.18;
    let h: number;
    if (block.type === 'chart') h = Math.max(3.2, bottom - cursor - gap);
    else if (block.type === 'image') h = Math.max(1.5, (block.width ?? 4) * 0.56);
    else if (block.type === 'table') {
      // A short table gets taller rows and larger type, so it fills its space instead of sitting at the top.
      const n = block.rows.length + 1;
      const rowH = block.rows.length <= 5 ? Math.min(1.0, Math.max(0.42, (bottom - cursor - gap) / n)) : 0.42;
      h = n * rowH;
    } else if (block.type === 'stat') h = textHeight(block.value, w, size) + textHeight(block.label, w, theme.scale.body) + 0.2;
    else h = textHeight(text, w - (block.type === 'bullets' ? Math.max(0.35, bulletIndent(size)) : 0), size) + 0.1;
    const role: Box['role'] = block.type === 'heading' ? 'title' : block.type === 'stat' ? 'stat' : block.type === 'quote' ? 'quote' : block.type === 'bullets' ? 'bullets' : (block.type as Box['role']);
    out.push({ role, block: index, x, y: cursor, w, h, size, text });
    cursor += h + gap;
  }
  return out;
}

/** Share of the body height the boxes cover, from the body top to the bottom margin. */
export function fillShare(boxes: Box[], top: number, bottom: number): number {
  const body = boxes.filter((b) => b.block !== undefined && b.role !== 'panel' && b.role !== 'step' && b.role !== 'footer');
  if (!body.length) return 0;
  const end = Math.max(...body.map((b) => b.y + b.h));
  return Math.max(0, Math.min(1, (end - top) / (bottom - top)));
}

/** Grows the words until the body covers the target share. Returns undefined when even the largest size falls short. */
function fillBody(items: [Block, number][], m: number, W: number, top: number, bottom: number, theme: Theme): Box[] | undefined {
  // Words never grow to fill a page: the same body size on every slide. A short list becomes points instead.
  for (const grow of [1]) {
    const boxes = stack(items, m, top, W, bottom, theme, grow);
    if (fillShare(boxes, top, bottom) >= FILL_TARGET) return boxes;
  }
  return undefined;
}

/** A row of points, one per short statement: a large number and the words, down the full height of the body. */
function pointBoxes(items: [Block, number][], m: number, W: number, top: number, bottom: number, theme: Theme): Box[] {
  const pts = items.flatMap(([block, index]) => (block.type === 'bullets' ? block.items.map((t): [string, number] => [t, index]) : []));
  const n = pts.length;
  const gap = 0.4;
  const colW = (W - gap * (n - 1)) / n;
  // The largest size at which every point's words fit the height of its column, stepping down from the title size.
  const boxH = bottom - top - 0.4;
  let size = theme.scale.title;
  while (size > theme.scale.body && pts.some(([t]) => textHeight(t, colW, size) + ((size * 1.2) / 72) * 1.1 > boxH)) size -= 2;
  const out: Box[] = [];
  pts.forEach(([text, index], i) => {
    const x = m + i * (colW + gap);
    out.push({ role: 'step', block: index, x, y: top, w: colW, h: 0.12, size: 0, text: '', tone: 'accent' });
    out.push({ role: 'point', block: index, x, y: top + 0.4, w: colW, h: bottom - top - 0.4, size, text, num: String(i + 1).padStart(2, '0'), tone: 'ink' });
  });
  return out;
}

/** Footer: the page number on the right, and a source line on the left when the page gives one. */
function footerBoxes(page: Page, index: number, theme: Theme, slideW: number, slideH: number): Box[] {
  const m = theme.margin;
  const out: Box[] = [{ role: 'footer', x: slideW - m - 1, y: slideH - 0.5, w: 1, h: 0.3, size: theme.scale.caption, text: String(index + 1), tone: 'muted', align: 'right' }];
  if (page.source) out.push({ role: 'footer', x: m, y: slideH - 0.5, w: slideW * 0.7, h: 0.3, size: theme.scale.caption, text: page.source, tone: 'muted' });
  return out;
}

/** Boxes for one page. The result is the same for the writer and the checks. */
export function pageBoxes(page: Page, index: number, theme: Theme, slideW = SLIDE_W, slideH = SLIDE_H, previous: SlideLayout[] = []): { layout: SlideLayout; boxes: Box[] } {
  let layout = chooseLayout(page, index, previous);
  const m = theme.margin;
  const W = slideW - 2 * m;
  const bottom = slideH - m;
  const top = bodyTopFor(theme);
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
      // The cover title takes the height its words need, and the subtitle sits one line below it.
      const coverTitleH = textHeight(titleText, coverW, theme.scale.display) + 0.15;
      boxes.push({ role: 'title', x: coverX, y: 2.0, w: coverW, h: coverTitleH, size: theme.scale.display, text: titleText, tone: 'ink', bold: true });
      const subtitleY = 2.0 + coverTitleH + 0.35;
      boxes.push(...stack(all, coverX, subtitleY, coverW, bottom, theme, 1, theme.scale.heading + 6));
      break;
    }
    case 'section':
      boxes.push({ role: 'panel', x: 0, y: 0, w: slideW, h: slideH, size: 0, text: '', tone: 'accent' });
      boxes.push({ role: 'title', x: m + 0.6, y: 2.6, w: W - 1.2, h: 2.2, size: theme.scale.display, text: titleText, tone: 'onAccent', bold: true, align: 'center' });
      if (all.length) boxes.push(...stack(all, m + 1.6, 5.0, W - 3.2, bottom, theme, 1, theme.scale.heading).map((b) => ({ ...b, tone: 'onAccent' as Tone, align: 'center' as const })));
      break;
    case 'statement': {
      const sentence = page.blocks[0]?.type === 'text' ? page.blocks[0].text : titleText;
      // The largest size at which the sentence fits its four inches, from a display size down.
      let size = theme.scale.display + 14;
      while (size > theme.scale.display && textHeight(sentence, W - 0.8, size) > 4.0) size -= 2;
      boxes.push({ role: 'title', x: m + 0.4, y: 1.6, w: W - 0.8, h: 4.0, size, text: sentence, tone: 'ink', bold: true, align: 'left' });
      break;
    }
    case 'closing':
      boxes.push({ role: 'panel', x: 0, y: slideH - 2.4, w: slideW, h: 2.4, size: 0, text: '', tone: 'accent' });
      boxes.push({ role: 'title', x: m, y: 1.8, w: W, h: 2.0, size: theme.scale.display, text: titleText, tone: 'ink', bold: true });
      boxes.push(...stack(all, m, 4.2, W, slideH - 2.6, theme, 1, theme.scale.heading));
      break;
    case 'two-column':
      boxes.push(titleBox(m, TITLE_BOX_H, headingSize));
      boxes.push(...stack(all.slice(0, 1), m, top, half, bottom, theme));
      boxes.push(...stack(all.slice(1), m + half + 0.4, top, half, bottom, theme));
      break;
    case 'picture-text':
      boxes.push(titleBox(m, TITLE_BOX_H, headingSize));
      boxes.push(...stack(ofType('image'), m, top, half, bottom, theme));
      boxes.push(...stack(rest('image'), m + half + 0.4, top, half, bottom, theme));
      break;
    case 'stat': {
      boxes.push(titleBox(m, TITLE_BOX_H, headingSize));
      const stats = ofType('stat');
      const cardW = stats.length ? (W - 0.3 * (stats.length - 1)) / stats.length : W;
      stats.forEach(([block, index], i) => {
        boxes.push({ role: 'stat', block: index, x: m + i * (cardW + 0.3), y: top, w: cardW, h: 2.8, size: FIGURE_SIZE, text: blockText(block) });
      });
      boxes.push(...stack(rest('stat'), m, top + 3.1, W, bottom, theme));
      break;
    }
    case 'three-figures': {
      boxes.push(titleBox(m, TITLE_BOX_H, headingSize));
      const stats = ofType('stat');
      const cardW = (W - 0.6) / 3;
      stats.slice(0, 3).forEach(([block, index], i) => {
        boxes.push({ role: 'stat', block: index, x: m + i * (cardW + 0.3), y: top, w: cardW, h: 3.0, size: FIGURE_SIZE, text: blockText(block) });
      });
      boxes.push(...stack(rest('stat'), m, top + 3.3, W, bottom, theme));
      break;
    }
    case 'comparison': {
      boxes.push(titleBox(m, TITLE_BOX_H, headingSize));
      const heads = ofType('heading');
      const lists = ofType('bullets');
      heads.slice(0, 2).forEach(([block, index], i) => {
        boxes.push({ role: 'kicker', block: index, x: m + i * (half + 0.4), y: top, w: half, h: 0.6, size: theme.scale.heading, text: blockText(block), tone: 'accent', bold: true });
      });
      lists.slice(0, 2).forEach(([block, index], i) => {
        boxes.push(...stack([[block, index]], m + i * (half + 0.4), top + 0.8, half, bottom, theme));
      });
      break;
    }
    case 'timeline':
    case 'process': {
      boxes.push(titleBox(m, TITLE_BOX_H, headingSize));
      const items: [Block, number][] = all
        .filter(([b]) => b.type === 'stat' || b.type === 'bullets' || b.type === 'text')
        .flatMap(([b, i]): [Block, number][] => (b.type === 'bullets' ? b.items.map((t): [Block, number] => [{ type: 'text', text: t }, i]) : [[b, i]]));
      const count = Math.max(1, Math.min(items.length, 5));
      const cellW = (W - 0.3 * (count - 1)) / count;
      // The steps sit in the middle of the body, not at its top edge with the lower half empty.
      const stepsTop = Math.max(top, top + (bottom - top - 3.0) / 2 - 0.4);
      items.slice(0, count).forEach(([block, index], i) => {
        const x = m + i * (cellW + 0.3);
        boxes.push({ role: 'step', block: index, x, y: stepsTop, w: cellW, h: 0.12, size: 0, text: '', tone: 'accent' });
        const isStat = block.type === 'stat';
        const text = block.type === 'stat' ? `${block.value}\n${block.label}` : block.type === 'text' ? block.text : '';
        if (isStat) boxes.push({ role: 'stat', block: index, x, y: stepsTop + 0.3, w: cellW, h: 2.6, size: FIGURE_SIZE, text, tone: 'ink' });
        else boxes.push({ role: 'point', block: index, x, y: stepsTop + 0.4, w: cellW, h: 2.6, size: theme.scale.body + 4, text, num: String(i + 1).padStart(2, '0'), tone: 'ink' });
      });
      break;
    }
    case 'quote': {
      // A quote sits in the middle of the page, not at the top with an empty half below it.
      const quoteH = all.reduce((n, [b]) => n + textHeight(blockText(b), W - 1.6, blockSize(b, theme)) + 0.3, 0);
      boxes.push(...stack(all, m + 0.8, Math.max(top, (slideH - quoteH) / 2), W - 1.6, bottom, theme));
      break;
    }
    case 'table':
    case 'chart':
      boxes.push(titleBox(m, TITLE_BOX_H, headingSize));
      boxes.push(...stack(all, m, top, W, bottom, theme));
      break;
    case 'points':
      boxes.push(titleBox(m, TITLE_BOX_H, headingSize));
      boxes.push(...pointBoxes(all, m, W, top, bottom, theme));
      break;
    case 'content':
    default: {
      boxes.push(titleBox(m, TITLE_BOX_H, headingSize));
      const filled = fillBody(all, m, W, top, bottom, theme);
      if (filled) boxes.push(...filled);
      else {
        // Few short statements: a row of numbered points fills the page; anything else keeps the largest words.
        const onlyBullets = all.length === 1 && all[0]![0].type === 'bullets';
        const count = onlyBullets ? (all[0]![0] as Extract<Block, { type: 'bullets' }>).items.length : 0;
        if (onlyBullets && count >= 2 && count <= 4) {
          layout = 'points';
          boxes.push(...pointBoxes(all, m, W, top, bottom, theme));
        } else boxes.push(...stack(all, m, top, W, bottom, theme, 2));
      }
      break;
    }
  }
  if (layout !== 'title' && layout !== 'section' && layout !== 'closing' && layout !== 'statement') boxes.push(...footerBoxes(page, index, theme, slideW, slideH));
  return { layout, boxes };
}

/** Poster paper sizes in inches, portrait width by height. Landscape swaps them. Text scales with the short side. */
export function posterSize(format: PosterFormat): { w: number; h: number; scale: number } {
  const base = format.size === 'A3' ? { w: 11.69, h: 16.54 } : format.size === 'square' ? { w: 11, h: 11 } : { w: 8.27, h: 11.69 };
  const landscape = format.orientation === 'landscape' && format.size !== 'square';
  const w = landscape ? base.h : base.w;
  const h = landscape ? base.w : base.h;
  return { w, h, scale: Math.min(w, h) / 8.27 };
}

/** How a poster's space is spent: the gap scale, the body text scale, and one or two columns for the blocks under the title. */
export interface PosterOptions {
  gap?: number;
  text?: number;
  columns?: 1 | 2;
  /** The title's size as a share of the largest size it may take. Tight variants use less. */
  title?: number;
  /** For the fullest pages: the date line's size as a share of its usual one, still larger than everything but the title. Bullets are then the size of the text. */
  lead?: number;
}

/** The space a bullet mark takes before its words, in inches. Lines after the first start there too, under the words. */
export const bulletIndent = (sizePt: number): number => (sizePt * 1.1) / 72;

/** Height in inches of a table at its wrapped rows: each row is as tall as its tallest cell in that cell's column, plus the cell margin. */
export function tableHeight(block: Extract<Block, { type: 'table' }>, widthIn: number, sizePt: number): number {
  const { widths } = tableColumns(block, widthIn, sizePt);
  const rows = [block.header, ...block.rows.map((r) => r.map(String))];
  return rows.reduce((n, row) => n + Math.max(0, ...row.map((cell, i) => textHeight(cell, (widths[i] ?? widthIn) - TABLE_CELL_MARGIN, sizePt))) + TABLE_CELL_MARGIN, 0);
}

/** The space beside the words of a table cell, both sides together, in inches. */
const TABLE_CELL_MARGIN = 0.2;

/**
 * The width of each column of a table, in inches. A column is never narrower than its longest word, so no word breaks in the
 * middle; the space left goes to the columns with the most to say. `fits` is false when the longest words alone need more width.
 */
export function tableColumns(block: Extract<Block, { type: 'table' }>, widthIn: number, sizePt: number): { widths: number[]; fits: boolean } {
  const count = Math.max(1, block.header.length);
  const rows = [block.header, ...block.rows.map((r) => r.map(String))];
  // Bold capitals are wider than the average letter, so a word is given a little more than the average.
  const wide = (chars: number) => (chars * sizePt * 0.62) / 72 + TABLE_CELL_MARGIN;
  const cells = Array.from({ length: count }, (_, i) => rows.map((r) => r[i] ?? ''));
  const least = cells.map((c) => wide(Math.max(1, ...c.flatMap((t) => t.split(/\s+/)).map((word) => word.length))));
  const wanted = cells.map((c, i) => Math.max(least[i]!, wide(Math.max(1, ...c.map((t) => t.length)))));
  const needed = least.reduce((n, v) => n + v, 0);
  if (needed > widthIn + 0.01) return { widths: least.map((v) => (v / needed) * widthIn), fits: false };
  const spare = widthIn - needed;
  const more = wanted.map((v, i) => v - least[i]!);
  const total = more.reduce((n, v) => n + v, 0);
  // With room for every line whole, the rest is shared equally.
  if (total <= spare) return { widths: wanted.map((v) => v + (spare - total) / count), fits: true };
  return { widths: least.map((v, i) => v + (more[i]! / total) * spare), fits: true };
}

/** Boxes for a poster: a title that fills about a third of the height, one picture slot, the text, and a date and place band. */
export function posterBoxes(page: Page, theme: Theme, format: PosterFormat, opts: PosterOptions = {}): { w: number; h: number; boxes: Box[] } {
  const { w, h, scale } = posterSize(format);
  const gap = opts.gap ?? 1;
  const textK = opts.text ?? 1;
  const columns = opts.columns ?? 1;
  const m = 0.8;
  const W = w - 2 * m;
  const bandH = format.date || format.place ? 1.5 : 0;
  const bandY = h - bandH;
  const boxes: Box[] = [];
  const titleText = page.title ?? '';
  // The largest size at which the title's wrapped lines take no more than a third of the poster, scaled down by the variant.
  let titleSize = Math.round(theme.scale.display * scale * 0.9);
  for (let s = 200; s >= 40; s -= 4) {
    if (textHeight(titleText, W, s, TITLE_EM) <= h / 3) {
      titleSize = s;
      break;
    }
  }
  titleSize = Math.round(titleSize * (opts.title ?? 1));
  const titleH = Math.max(1.5, textHeight(titleText, W, titleSize, TITLE_EM) + 0.2);
  boxes.push({ role: 'title', x: m, y: m, w: W, h: titleH, size: titleSize, text: titleText, tone: 'ink', bold: true });
  let y = m + titleH + 0.3 * gap;
  const all: [Block, number][] = page.blocks.map((b, i) => [b, i]);
  // The date and time are set large in the accent colour, straight under the title, so they read from across the room.
  const when = whenWhere(page).when;
  const whenBlocks = all.filter(([b]) => isWhenText(b, when));
  for (const [block, index] of whenBlocks) {
    const text = block.type === 'text' ? block.text : '';
    // At least twice the body size, and 40% of the title, so it reads from across a room whatever the title's size.
    let size = Math.round(Math.max(titleSize * 0.4, (theme.scale.body + 2) * scale * textK * 2) * (opts.lead ?? 1));
    while (size > 20 && textHeight(text, W, size, TITLE_EM) > h * 0.12) size -= 2;
    const bh = textHeight(text, W, size, TITLE_EM) + 0.2;
    boxes.push({ role: 'title', block: index, x: m, y, w: W, h: bh, size, text, tone: 'accent', bold: true });
    y += bh + 0.2 * gap;
  }
  const pictures = all.filter(([b]) => b.type === 'image');
  if (pictures.length) {
    const slotH = Math.max(2, (bandY - y - 2.2) * 0.6);
    pictures.slice(0, 1).forEach(([block, index]) => boxes.push({ role: 'image', block: index, x: m, y, w: W, h: slotH, size: 0, text: block.type === 'image' ? block.alt : '' }));
    y += slotH + 0.3 * gap;
  }
  // A heading that repeats the title is already on the board, so it is not drawn twice.
  const body = all.filter(([b]) => b.type !== 'image' && !isWhenText(b, when) && !(b.type === 'heading' && b.text.trim().toLowerCase() === (page.title ?? '').trim().toLowerCase()));
  const colW = columns === 2 ? (W - 0.4) / 2 : W;
  const sized = body.map(([block, index]) => {
    // Bullets are set a little larger than the text, except on the fullest pages (those that also use a smaller date line).
    const size = Math.round((block.type === 'bullets' && opts.lead === undefined ? theme.scale.body + 6 : theme.scale.body + 2) * scale * textK);
    const text = block.type === 'bullets' ? block.items.join('\n') : block.type === 'text' || block.type === 'quote' ? block.text : block.type === 'heading' ? block.text : blockText(block);
    // A table is as tall as its wrapped rows, and a clear gap follows it, so the words after it never touch its last row.
    const bh = block.type === 'table' ? tableHeight(block, colW, size) + 0.3 : textHeight(text, colW - (block.type === 'bullets' ? bulletIndent(size) : 0), size) + 0.2;
    return { block, index, size, text, bh };
  });
  const place = (items: typeof sized, x: number, top: number, width = colW) => {
    let cur = top;
    for (const { block, index, size, text, bh } of items) {
      boxes.push({ role: block.type === 'heading' ? 'title' : block.type === 'bullets' ? 'bullets' : 'text', block: index, x, y: cur, w: width, h: bh, size, text, tone: 'ink' });
      cur += bh + 0.2 * gap;
    }
    return cur;
  };
  if (columns === 1) place(sized, m, y);
  else {
    // Two columns: the split leaves the taller column as short as it can. A heading never ends the left column: it moves across with the block it names.
    // A table whose words would break in half the width goes under both columns at the full width, with the heading that names it.
    const isWide = (b: (typeof sized)[number] | undefined) => b?.block.type === 'table' && !tableColumns(b.block, colW, b.size).fits;
    const wide = sized
      .filter((b, i) => isWide(b) || (b.block.type === 'heading' && isWide(sized[i + 1])))
      .map((b) => ({ ...b, bh: b.block.type === 'table' ? tableHeight(b.block, W, b.size) + 0.3 : textHeight(b.text, W, b.size) + 0.2 }));
    const wideAt = new Set(wide.map((b) => b.index));
    const inColumns = sized.filter((b) => !wideAt.has(b.index));
    const heights = inColumns.map((b) => b.bh + 0.2 * gap);
    const total = heights.reduce((n, v) => n + v, 0);
    let split = inColumns.length;
    let best = Infinity;
    let left = 0;
    for (let k = 1; k < inColumns.length; k++) {
      left += heights[k - 1]!;
      if (inColumns[k - 1]!.block.type === 'heading') continue;
      const taller = Math.max(left, total - left);
      if (taller < best) {
        best = taller;
        split = k;
      }
    }
    const below = Math.max(place(inColumns.slice(0, split), m, y), place(inColumns.slice(split), m + colW + 0.4, y));
    place(wide, m, below, W);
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

/** A short text block that is a date or time, to be set large under the title. */
function isWhenText(block: Block, when: string[]): boolean {
  return block.type === 'text' && block.text.length <= 80 && when.some((w) => block.text.includes(w));
}

/** Finds boxes that spill past the page, or text that needs more height than its box has. */
export function boxProblems(boxes: Box[], slideW = SLIDE_W, slideH = SLIDE_H): { kind: 'outside' | 'overflow' | 'overlap'; detail: string }[] {
  const problems: { kind: 'outside' | 'overflow' | 'overlap'; detail: string }[] = [];
  boxes.forEach((b, i) => {
    if (b.x < 0 || b.y < 0 || b.x + b.w > slideW + 1e-6 || b.y + b.h > slideH + 1e-6) problems.push({ kind: 'outside', detail: `${b.role} box ${i}` });
    if (b.role === 'panel' || b.role === 'step') return;
    let needed = textHeight(b.text, b.w - (b.role === 'bullets' ? bulletIndent(b.size) : 0), b.size) + 0.05;
    if (b.role === 'stat') {
      const [value = '', ...rest] = b.text.split('\n');
      needed = textHeight(value, b.w, b.size) + textHeight(rest.join('\n'), b.w, 16) + 0.05;
    }
    if (b.role === 'point') needed += ((b.size * 1.2) / 72) * 1.1 + 0.05;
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
