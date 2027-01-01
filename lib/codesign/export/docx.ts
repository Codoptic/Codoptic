/**
 * Word from a design: the words of each board, in reading order, as editable Word text, with its pictures. Charts and drawings
 * are not written (Word keeps the words and the pictures only), and the notes say what was left out. The look is the nearest of
 * Word's built-in themes, not the design's own fonts and colours: PDF is the exact look.
 */
import { encode } from '@/lib/documents';
import type { Block, DocumentModel, Page, Run } from '@/lib/documents/model';
import type { ThemeName } from '@/lib/documents/themes';
import { pictureSize, type PictureInfo } from '@/lib/documents/image';
import { TEXT_TAGS, isElement, textOf, directTextOf } from '@/lib/codesign/checks/context';
import { readingOrder } from '@/lib/codesign/order';
import type { Board, Design, DesignElement, DesignNode } from '@/lib/codesign/types';
import { designWordLook } from './docxLook';

/** Elements that sit inside a line of text: a container with only these is text, and its size can make it a heading. */
const INLINE = new Set(['a', 'strong', 'em', 'u', 's', 'small', 'sup', 'sub', 'span', 'code', 'mark', 'br']);

const HEADING_LEVEL: Record<string, 1 | 2 | 3> = { h1: 1, h2: 2, h3: 3, h4: 3, h5: 3, h6: 3 };
const ASSET_SRC = /^asset:([A-Za-z0-9_-]{1,64})$/;
const PICTURE_DATA = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/;

/** What a walk shares: the lists written so far (each list is its own instance in Word) and the board's width in CSS pixels. */
interface WalkContext {
  lists: number;
  boardWidth: number;
}

/** A design's pixels are 96 to the inch, as Word's own picture sizes are. */
const PICTURE_PX_PER_INCH = 96;

export interface WordNotes {
  charts: number;
  drawings: number;
  missingPictures: number;
  unsupportedPictures: number;
}

export interface WordPlan {
  doc: DocumentModel;
  pictures: Map<string, PictureInfo>;
  left: WordNotes;
  /** Whether the design's own fonts and colours are used, and the fonts Word does not have. */
  look: { applied: boolean; substituted: string[] };
}

/** The nearest built-in Word theme: a dark board reads as `night`, anything else as `plain`. */
export function nearestTheme(board: Board | undefined): ThemeName {
  const bg = board?.root.style['background-color'];
  const m = bg ? /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(bg) : null;
  if (!m) return 'plain';
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return 0.299 * r + 0.587 * g + 0.114 * b < 110 ? 'night' : 'plain';
}

/** The design's words and pictures as a report, one page per board. Pure: nothing is written here. */
export function wordPlan(design: Design, boardIds: string[], assets: Record<string, string>): WordPlan {
  const pictures = new Map<string, PictureInfo>();
  const left: WordNotes = { charts: 0, drawings: 0, missingPictures: 0, unsupportedPictures: 0 };
  const pages: Page[] = [];
  const boards = boardIds.map((id) => design.boards.find((b) => b.id === id)).filter((b): b is Board => b !== undefined);
  const ctx: WalkContext = { lists: 0, boardWidth: 0 };
  const ownHeading: boolean[] = [];
  boards.forEach((board, index) => {
    const blocks: Block[] = [];
    const used = new Set<string>();
    ctx.boardWidth = board.w;
    collect(board.root, blocks, left, assets, pictures, used, ctx);
    // A board with a heading of its own is titled by that heading: the design's title and the board's name are left out.
    // A board without one is titled by its name; the design's title is written once, above the first board, only when that board has no heading.
    const own = blocks.some((b) => b.type === 'heading');
    ownHeading.push(own);
    pages.push({ ...(own ? {} : { title: board.name || `Board ${index + 1}` }), blocks, newPage: index > 0 });
  });
  const theme = nearestTheme(boards[0]);
  const look = designWordLook(design, boards, theme);
  const titleLine = ownHeading[0] !== true;
  const doc: DocumentModel = { kind: 'report', title: design.title || 'Codesign', theme, pages, titleLine, pageHeader: false, ...(look ? { customTheme: look.theme } : {}) };
  return { doc, pictures, left, look: { applied: look !== null, substituted: look?.substituted ?? [] } };
}

/**
 * A hidden paragraph hides its words up to the first block inside it. From that block on, the browser has moved the content out
 * of the paragraph, so it shows unless its own mark hides it. Words run together in one paragraph, as the drawn page sets them.
 */
function afterHiddenParagraph(el: DesignElement, out: Block[], left: WordNotes, assets: Record<string, string>, pictures: Map<string, PictureInfo>, used: Set<string>, ctx: WalkContext): void {
  const at = el.children.findIndex((c) => isElement(c) && CLOSES_PARAGRAPH.has(c.tag));
  if (at < 0) return;
  let run: DesignNode[] = [];
  const flush = () => {
    if (!run.length) return;
    const runEls = run.filter(isElement);
    // Words and inline parts form one paragraph; a picture or a block in the run is written on its own.
    if (runEls.every((c) => INLINE.has(c.tag))) collect({ ...el, id: `${el.id}-after`, hidden: false, children: run }, out, left, assets, pictures, used, ctx);
    else for (const node of run) if (isElement(node)) collect(node, out, left, assets, pictures, used, ctx);
    run = [];
  };
  for (const node of el.children.slice(at) as DesignNode[]) {
    if (isElement(node) && CLOSES_PARAGRAPH.has(node.tag)) {
      flush();
      collect(node, out, left, assets, pictures, used, ctx);
    } else run.push(node);
  }
  flush();
}

function isText(el: DesignElement): boolean {
  return TEXT_TAGS.has(el.tag);
}

/**
 * Tags whose start tag closes an open paragraph, as the browser's HTML parser does. The drawn board is parsed by the browser, so a
 * block written inside a paragraph is moved out of it, and a hidden paragraph does not hide the block that the parser moves out.
 */
const CLOSES_PARAGRAPH = new Set(['address', 'article', 'aside', 'blockquote', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'ul']);

/** Visits an element in reading order, turning it into blocks. Hidden elements are left out, as in the drawn board. */
function collect(el: DesignElement, out: Block[], left: WordNotes, assets: Record<string, string>, pictures: Map<string, PictureInfo>, used: Set<string>, ctx: WalkContext): void {
  if (el.hidden) {
    if (el.tag === 'p') afterHiddenParagraph(el, out, left, assets, pictures, used, ctx);
    return;
  }
  if (el.chart) {
    left.charts += 1;
    return;
  }
  const heading = HEADING_LEVEL[el.tag];
  if (heading) {
    const text = inlineText(el).text;
    if (text) out.push({ type: 'heading', text, level: heading });
    return;
  }
  if (el.tag === 'ul' || el.tag === 'ol') {
    // A nested list is written one level further in, with its own numbers or bullets. An item's own words come before its list.
    const items: string[] = [];
    const levels: number[] = [];
    const orderedItems: boolean[] = [];
    const walkList = (list: DesignElement, level: number) => {
      for (const li of list.children.filter(isElement).filter((c) => c.tag === 'li' && !c.hidden)) {
        const own = textOf({ ...li, children: li.children.filter((c) => !isElement(c) || (c.tag !== 'ul' && c.tag !== 'ol')) });
        if (own) {
          items.push(own);
          levels.push(level);
          orderedItems.push(list.tag === 'ol');
        }
        for (const nested of li.children.filter(isElement).filter((c) => (c.tag === 'ul' || c.tag === 'ol') && !c.hidden)) walkList(nested, level + 1);
      }
    };
    // Words written straight inside a list, outside any item, are kept as a paragraph before the list.
    const loose = directTextOf(el);
    if (loose) out.push({ type: 'text', text: loose });
    walkList(el, 0);
    // Each list is its own instance of Word's numbering, so a list after a list starts again at 1.
    ctx.lists += 1;
    if (items.length) out.push({ type: 'bullets', items, ...(levels.some((l) => l > 0) ? { levels } : {}), native: { instance: ctx.lists, orderedItems } });
    return;
  }
  if (el.tag === 'table') {
    // A table keeps its rows whether they are written directly or inside a head, body or foot section.
    const sections = el.children.filter(isElement).filter((c) => !c.hidden).flatMap((c) => (c.tag === 'thead' || c.tag === 'tbody' ? c.children.filter(isElement) : [c]));
    const rows = sections.filter((c) => c.tag === 'tr' && !c.hidden).map((tr) => tr.children.filter(isElement).filter((cell) => !cell.hidden).map((cell) => textOf(cell)));
    // Words written straight inside a table, outside its rows, are kept as a paragraph before the table.
    const loose = directTextOf(el);
    if (loose) out.push({ type: 'text', text: loose });
    const [header = [], ...body] = rows;
    if (header.length) out.push({ type: 'table', header, rows: body });
    return;
  }
  if (el.tag === 'img') {
    const src = el.attrs?.src ?? '';
    const match = ASSET_SRC.exec(src);
    if (!match) {
      left.unsupportedPictures += 1;
      return;
    }
    const id = match[1]!;
    const url = assets[id];
    const m = url ? PICTURE_DATA.exec(url) : null;
    if (!m) {
      left.missingPictures += 1;
      return;
    }
    const data = Buffer.from(m[2]!, 'base64');
    const size = pictureSize(data);
    if (!size) {
      left.unsupportedPictures += 1;
      return;
    }
    if (!used.has(id)) {
      pictures.set(id, { type: size.type === 'jpg' ? 'jpg' : 'png', width: size.width, height: size.height, data });
      used.add(id);
    }
    // The picture takes the share of the board's width that it takes on the board, and never more than its own size in the design.
    const box = pictureBox(el, ctx.boardWidth);
    out.push({ type: 'image', path: id, alt: el.attrs?.alt || el.name || 'Picture', ...box });
    return;
  }
  if (el.tag === 'svg') {
    left.drawings += 1;
    return;
  }
  // Text that is set large and has nothing but words inside it is a heading, as a heading tag would be.
  const level = headingBySize(el);
  if (level && inlineText(el).text) {
    out.push({ type: 'heading', text: inlineText(el).text, level });
    return;
  }
  if (isText(el)) {
    const { text, runs } = inlineText(el);
    if (text) out.push(runs ? { type: 'text', text, runs } : { type: 'text', text });
    return;
  }
  // A container: its own words first, then its children in order. A container with boxes placed by hand reads them by place.
  const own = directTextOf(el);
  if (own) out.push({ type: 'text', text: own });
  for (const child of inPlaceOrder(el.children as DesignNode[])) if (isElement(child)) collect(child, out, left, assets, pictures, used, ctx);
}

/**
 * A picture's share of the text width, from its width on the board (CSS pixels), and its own width in the design in inches
 * (96 pixels to the inch). A picture without a width in pixels gets its own size only.
 */
export function pictureBox(el: DesignElement, boardWidth: number): { share?: number; width?: number } {
  const px = /^(\d+(?:\.\d+)?)px$/.exec(el.style.width ?? '');
  const pct = /^(\d+(?:\.\d+)?)%$/.exec(el.style.width ?? '');
  if (px) {
    const designPx = Number(px[1]);
    return boardWidth > 0 ? { share: Math.min(1, designPx / boardWidth), width: designPx / PICTURE_PX_PER_INCH } : { width: designPx / PICTURE_PX_PER_INCH };
  }
  if (pct) return { share: Math.min(1, Number(pct[1]) / 100) };
  return {};
}

/** The heading level a large line of text stands for, or undefined. Only a container with inline words only is judged. */
function headingBySize(el: DesignElement): 1 | 2 | 3 | undefined {
  if (el.children.some((c) => isElement(c) && !INLINE.has(c.tag))) return undefined;
  const size = /^(\d+(?:\.\d+)?)px$/.exec(el.style['font-size'] ?? '');
  if (!size) return undefined;
  const px = Number(size[1]);
  if (px >= 36) return 1;
  if (px >= 26) return 2;
  if (px >= 20) return 3;
  return undefined;
}

/**
 * The words of a paragraph, joined as they are written (no space is added where a bold or linked word sits in the middle of one),
 * with their looks (bold, slant, code, link). `runs` is undefined when the paragraph has no look at all.
 */
export function inlineText(el: DesignElement): { text: string; runs?: Run[] } {
  const runs: Run[] = [];
  const walk = (node: DesignNode, look: Omit<Run, 'text'>) => {
    if (!isElement(node)) {
      runs.push({ text: node.text, ...look });
      return;
    }
    if (node.hidden) return;
    const next: Omit<Run, 'text'> = { ...look };
    if (node.tag === 'strong') next.bold = true;
    if (node.tag === 'em') next.italic = true;
    if (node.tag === 'code') next.code = true;
    if (node.tag === 'a' && node.attrs?.href) next.href = node.attrs.href;
    for (const child of node.children as DesignNode[]) walk(child, next);
  };
  for (const child of el.children as DesignNode[]) walk(child, {});
  // Spaces are collapsed as the drawn page collapses them; empty pieces go; the words join up with the looks kept.
  const cleaned = runs.map((r) => ({ ...r, text: r.text.replace(/\s+/g, ' ') })).filter((r) => r.text !== '');
  if (cleaned.length) {
    cleaned[0]!.text = cleaned[0]!.text.replace(/^ /, '');
    cleaned[cleaned.length - 1]!.text = cleaned[cleaned.length - 1]!.text.replace(/ $/, '');
  }
  const kept = cleaned.filter((r) => r.text !== '');
  const text = kept.map((r) => r.text).join('');
  const looked = kept.some((r) => r.bold || r.italic || r.code || r.href);
  return looked ? { text, runs: kept } : { text };
}

/** Children in reading order by place, when every child is placed by hand. Otherwise the order they were written in. */
function inPlaceOrder(children: DesignNode[]): DesignNode[] {
  const els = children.filter(isElement);
  const px = (e: DesignElement, key: 'left' | 'top' | 'height') => {
    const m = /^(-?\d+(?:\.\d+)?)px$/.exec(e.style[key] ?? '');
    return m ? Number(m[1]) : undefined;
  };
  const placed = els.filter((e) => px(e, 'left') !== undefined && px(e, 'top') !== undefined);
  if (els.length < 2 || placed.length !== els.length) return children;
  const boxes = placed.map((e) => ({ id: e.id, x: px(e, 'left')!, y: px(e, 'top')!, h: px(e, 'height') ?? 24, el: e }));
  return readingOrder(boxes).map((b) => b.el);
}

/** Plain sentences for what Word could not keep. Empty when all was kept. */
export function wordNotes(left: WordNotes, look?: { applied: boolean; substituted: string[] }): string[] {
  const notes = ['Word keeps the words and the pictures, in reading order. Fonts and colours are the design\u2019s where Word has them, otherwise Word\u2019s nearest look; PDF keeps the exact look.'];
  for (const sub of look?.substituted ?? []) notes.push(`${sub.charAt(0).toUpperCase()}${sub.slice(1)}.`);
  const parts: string[] = [];
  if (left.charts) parts.push(`${left.charts} ${left.charts === 1 ? 'chart' : 'charts'}`);
  if (left.drawings) parts.push(`${left.drawings} ${left.drawings === 1 ? 'drawing' : 'drawings'}`);
  if (parts.length) notes.push(`${parts.join(' and ')} ${left.charts + left.drawings === 1 ? 'was' : 'were'} left out, because Word keeps the words and pictures only.`);
  if (left.missingPictures) notes.push(`${left.missingPictures} ${left.missingPictures === 1 ? 'picture is' : 'pictures are'} not in the design, so ${left.missingPictures === 1 ? 'it was' : 'they were'} left out.`);
  if (left.unsupportedPictures) notes.push(`${left.unsupportedPictures} ${left.unsupportedPictures === 1 ? 'picture is' : 'pictures are'} not a PNG or JPEG, so ${left.unsupportedPictures === 1 ? 'it was' : 'they were'} left out.`);
  return notes;
}

/** The Word file for the chosen boards. */
export async function exportWord(design: Design, boardIds: string[], assets: Record<string, string>): Promise<{ bytes: Buffer; notes: string[] }> {
  const plan = wordPlan(design, boardIds, assets);
  const result = await encode(plan.doc, plan.pictures);
  if (result.kind !== 'docx') throw new Error('Word could not be written for this design.');
  return { bytes: result.bytes, notes: wordNotes(plan.left, plan.look) };
}
