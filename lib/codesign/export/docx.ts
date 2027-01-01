/**
 * Word from a design: the words of each board, in reading order, as editable Word text, with its pictures. Charts and drawings
 * are not written (Word keeps the words and the pictures only), and the notes say what was left out. The look is the nearest of
 * Word's built-in themes, not the design's own fonts and colours: PDF is the exact look.
 */
import { encode } from '@/lib/documents';
import type { Block, DocumentModel, Page, Run, TableLook } from '@/lib/documents/model';
import type { Theme, ThemeName } from '@/lib/documents/themes';
import { pictureSize, type PictureInfo } from '@/lib/documents/image';
import { TEXT_TAGS, isElement, textOf, directTextOf } from '@/lib/codesign/checks/context';
import { readingOrder } from '@/lib/codesign/order';
import type { Board, Design, DesignElement, DesignNode } from '@/lib/codesign/types';
import { contrastOf, designWordLook, resolveColour } from './docxLook';
import { themeFor } from '@/lib/documents/themes';
import { landscapeOf, textWidthIn } from '@/lib/documents/docx';
import { wordTheme } from '@/lib/documents/wordType';
import type { Align } from '@/lib/documents/model';

/** Elements that sit inside a line of text: a container with only these is text, and its size can make it a heading. */
const INLINE = new Set(['a', 'strong', 'em', 'u', 's', 'small', 'sup', 'sub', 'span', 'code', 'mark', 'br']);

const HEADING_LEVEL: Record<string, 1 | 2 | 3> = { h1: 1, h2: 2, h3: 3, h4: 3, h5: 3, h6: 3 };
const ASSET_SRC = /^asset:([A-Za-z0-9_-]{1,64})$/;
const PICTURE_DATA = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/;

/** What a walk shares: the lists written so far (each list is its own instance in Word) and the board's width in CSS pixels. */
interface WalkContext {
  lists: number;
  boardWidth: number;
  /** Points on the page per design pixel of the board being walked (the text width over the board's width). */
  ptPerPx?: number;
  /** The body text size in points: a heading is never below it, nor above four times it. */
  bodyPt?: number;
  tokens: Design['tokens'];
  /** The board's own text colour: a block in it takes the theme's ink, so only a colour that differs from it is written. */
  rootColor?: string;
  /** The background of the board itself: a text block on it takes no shading of its own. */
  rootFill?: string;
  /** The colour, alignment and weight the element inherits from its ancestors, as the browser sets them. */
  inherited: Inherited;
  /** Elements left out of the body because the page footer takes them (a design's own footer with its page number). */
  skip?: Set<DesignElement>;
  /** The board's root: a colour only the root sets is the board's ink, not a colour of the design's own. */
  rootEl?: DesignElement;
  /** The board's ordinary text size and how many lines sit at each size: a large line is judged against them (V10 point 1). */
  profile?: BoardProfile;
  /**
   * Every line of the board's text is scaled to the page (V10 last, point 2): on a board wider than high, and on a narrow or large-set one
   * (a phone screen, a poster), whose ordinary text comes out larger than Word's body text. Otherwise only its headings and buttons were,
   * and a button stood at twice the size of the text it matches in the design.
   */
  sizeEveryLine?: boolean;
  /** A board no wider than it is high. */
  portrait?: boolean;
}

/** The least size of text on a landscape page, in points (every Word theme's minimum). */
const LANDSCAPE_MIN_PT = 10;

/** A board's text, measured in CSS pixels: its ordinary size (the size most of its characters have) and the lines set at each size. */
export interface BoardProfile {
  body: number;
  lines: Map<number, number>;
}

/** The size text takes when the design sets none: the browser's own default. */
const BROWSER_BODY_PX = 16;
/** A design's own physical size: 96 CSS pixels and 72 points to the inch. */
const REAL_PT_PER_PX = 72 / 96;
/** A board's ordinary text this many times Word's body text, or more, is sized line by line. */
const LARGER_THAN_BODY = 1.1;
/** A line this many times the ordinary size, or more, is a heading; a line no larger than this is text. */
const HEADING_RATIO = 1.3;
/** A line this many times the ordinary size, or more, is set large enough to keep its size in Word as text. */
const LARGE_TEXT_RATIO = 1.15;
/** Lines set at one size more than this many times are body text, however large that size is. */
const SHARED_SIZE_LINES = 3;

/** The board's ordinary text size, and how many lines are set at each size. A board with one size of text has none: it is the browser's default. */
export function boardProfile(board: Board): BoardProfile {
  const chars = new Map<number, number>();
  const lines = new Map<number, number>();
  const walk = (el: DesignElement, inherited: number) => {
    if (el.hidden) return;
    const px = ownPx(el) ?? inherited;
    let hasText = false;
    for (const node of el.children as DesignNode[]) {
      if (!isElement(node)) {
        const n = node.text.trim().length;
        if (n) {
          chars.set(px, (chars.get(px) ?? 0) + n);
          hasText = true;
        }
      } else walk(node, px);
    }
    if (hasText && !INLINE.has(el.tag)) lines.set(px, (lines.get(px) ?? 0) + 1);
  };
  walk(board.root, BROWSER_BODY_PX);
  // The most common size by characters; on a tie the smaller size, as ordinary text is the smaller one.
  let body = BROWSER_BODY_PX;
  if (chars.size > 1) {
    let best = -1;
    for (const [px, n] of [...chars].sort((a, b) => a[0] - b[0])) if (n > best) {
      best = n;
      body = px;
    }
  }
  return { body, lines };
}

/** The font size an element sets for itself in pixels, or undefined when it sets none. */
function ownPx(el: DesignElement): number | undefined {
  const m = /^(\d+(?:\.\d+)?)px$/.exec(el.style['font-size'] ?? '');
  return m ? Number(m[1]) : undefined;
}

/** The look a text block takes from the design: its colour (#RRGGBB), how it is aligned, and whether it is bold. */
interface Inherited {
  /** The font size the element draws at, in CSS pixels: its own, else the one it inherits. */
  px?: number;
  color?: string;
  align?: Align;
  bold?: boolean;
  /** The nearest background behind the element (a band, or a button's own fill), #RRGGBB. */
  fill?: string;
  /** Whether that background belongs to a button (or a block no wider than half its row), so it shades its words only. */
  button?: boolean;
}

/** A design's pixels are 96 to the inch, as Word's own picture sizes are. */
const PICTURE_PX_PER_INCH = 96;

export interface WordNotes {
  charts: number;
  drawings: number;
  /** Shapes with a background and no words (a colour block, a dot): Word keeps words and pictures only. Set when there are any. */
  shapes?: number;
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
  const bg = board?.root.style['background-color'] ?? board?.root.style.background;
  const m = bg ? /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(bg) : null;
  if (!m) return 'plain';
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return 0.299 * r + 0.587 * g + 0.114 * b < 110 ? 'night' : 'plain';
}

/**
 * One size per heading level, for Word's own heading styles, where every heading of that level has the same size. A level whose
 * headings differ keeps each size on its run instead (and the style's size then applies only to headings with none).
 */
function styleSizes(pages: Page[]): DocumentModel['headingSizes'] | undefined {
  const byLevel = new Map<number, Set<number | undefined>>();
  for (const page of pages) for (const b of page.blocks) if (b.type === 'heading') {
    const level = b.level ?? 2;
    byLevel.set(level, (byLevel.get(level) ?? new Set()).add(b.size));
  }
  const out: NonNullable<DocumentModel['headingSizes']> = {};
  for (const [level, sizes] of byLevel) {
    if (sizes.size !== 1 || sizes.has(undefined)) continue;
    const size = [...sizes][0]!;
    if (level === 1 || level === 2 || level === 3) out[level] = size;
  }
  for (const page of pages) for (const b of page.blocks) {
    if (b.type === 'heading' && (b.level ?? 2) in out) delete b.size;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Whether a heading is written in the blocks, including one inside a row or a band (a design's title beside its figure). */
function hasHeading(blocks: Block[]): boolean {
  return blocks.some((b) => b.type === 'heading' || (b.type === 'columns' && [...b.cells, ...(b.rows ?? []).flat()].some((cell) => hasHeading(cell))));
}

/** The design's words and pictures as a report, one page per board. Pure: nothing is written here. */
export function wordPlan(design: Design, boardIds: string[], assets: Record<string, string>): WordPlan {
  const pictures = new Map<string, PictureInfo>();
  const left: WordNotes = { charts: 0, drawings: 0, missingPictures: 0, unsupportedPictures: 0 };
  const pages: Page[] = [];
  const boards = boardIds.map((id) => design.boards.find((b) => b.id === id)).filter((b): b is Board => b !== undefined);
  const ctx: WalkContext = { lists: 0, boardWidth: 0, tokens: design.tokens, inherited: {} };
  // A design's own footer with its page number becomes the page footer, once. A board whose footer says something else keeps its own.
  let footer: DocumentModel['footer'];
  const ownHeading: boolean[] = [];
  const baseTheme = nearestTheme(boards[0]);
  // A board wider than high is a landscape page: its words are scaled to that page's text width.
  const textPtFor = (landscape: boolean) => textWidthIn(landscape ? landscapeOf(themeFor(baseTheme)) : themeFor(baseTheme)) * 72;
  ctx.bodyPt = themeFor(baseTheme).scale.body;
  const wordBody = wordTheme(themeFor(baseTheme)).scale.body;
  boards.forEach((board, index) => {
    const blocks: Block[] = [];
    const used = new Set<string>();
    ctx.boardWidth = board.w;
    ctx.rootEl = board.root;
    ctx.profile = boardProfile(board);
    ctx.rootFill = boardFill(board, design.tokens);
    const landscape = board.w > board.h;
    // A narrow board (a phone screen) is never drawn larger than it is: 96 pixels are an inch. Filling the page's width made its heading and
    // buttons twice the size of the text they stand beside.
    const fitting = board.w > 0 ? textPtFor(landscape) / board.w : undefined;
    const narrow = !landscape && (fitting ?? 0) >= REAL_PT_PER_PX;
    ctx.ptPerPx = narrow ? REAL_PT_PER_PX : fitting;
    ctx.portrait = !landscape;
    ctx.sizeEveryLine = landscape || narrow || (ctx.ptPerPx ?? 0) * (ctx.profile?.body ?? BROWSER_BODY_PX) > wordBody * LARGER_THAN_BODY;
    ctx.rootColor = resolveColour(board.root.style.color, design.tokens);
    const foundFooter = footerOf(board.root, design.tokens);
    if (foundFooter && (footer === undefined || (footer.left === foundFooter.footer.left && footer.page === foundFooter.footer.page))) {
      footer = foundFooter.footer;
      ctx.skip = new Set([foundFooter.el]);
    } else {
      ctx.skip = undefined;
    }
    collect(board.root, blocks, left, assets, pictures, used, ctx);
    if (ctx.sizeEveryLine) fitToPage(blocks, landscape ? landscapeOf(themeFor(baseTheme)) : themeFor(baseTheme), landscape ? themeFor(baseTheme).scale.body : wordBody, landscape);
    // A board's name is never printed (V10 last, point 4): the board's words are the page. The design's title is written once, above
    // the first board, only when that board has no heading of its own.
    ownHeading.push(hasHeading(blocks));
    pages.push({ blocks, newPage: index > 0, ...(landscape ? { landscape: true } : {}) });
  });
  const theme = baseTheme;
  const look = designWordLook(design, boards, theme);
  // Word has one page colour for the file. A board whose background differs from it is a shaded block across the width, with
  // its own words' colours (V10 point 5), so the words stay readable on the colour the design gave them.
  const filePage = normalise(look?.theme.colors.page ?? themeFor(theme).colors.page);
  boards.forEach((board, index) => {
    const fill = boardFill(board, design.tokens);
    const page = pages[index];
    if (!page || !fill || normalise(fill) === filePage) return;
    const ink = resolveColour(board.root.style.color, design.tokens);
    page.blocks = [{ type: 'columns', cells: [inkFor(page.blocks, normalise(fill), ink)], fill: normalise(fill) }];
  });
  const titleLine = ownHeading[0] !== true;
  const doc: DocumentModel = { kind: 'report', title: design.title || 'Codesign', theme, pages, titleLine, pageHeader: false, ...(look ? { customTheme: look.theme } : {}), ...(footer ? { footer } : {}) };
  const headingSizes = styleSizes(pages);
  if (headingSizes) doc.headingSizes = headingSizes;
  readableOnPage(doc);
  return { doc, pictures, left, look: { applied: look !== null, substituted: look?.substituted ?? [] } };
}

/**
 * A board whose every line is sized stays on one page: when its words, at their sizes, are taller than the page's text height, every size is scaled
 * down by the same share (never below the least size). The height is an estimate from the characters of each line.
 */
function fitToPage(blocks: Block[], theme: Theme, bodyPt: number, landscape: boolean): void {
  const width = textWidthIn(theme) * 72;
  const height = ((landscape ? PAGE_LANDSCAPE_HEIGHT_TWIPS : PAGE_PORTRAIT_HEIGHT_TWIPS) / TWIPS_PER_INCH - 2 * theme.margin) * 72;
  const estimate = heightOf(blocks, width, bodyPt);
  if (estimate <= height) return;
  const share = height / estimate;
  const shrink = (list: Block[]) => {
    for (const b of list) {
      if ((b.type === 'text' || b.type === 'heading') && b.size !== undefined) b.size = Math.max(LANDSCAPE_MIN_PT, Math.round(b.size * share * 2) / 2);
      if (b.type === 'columns') {
        b.cells.forEach(shrink);
        b.rows?.forEach((row) => row.forEach(shrink));
      }
    }
  };
  shrink(blocks);
}

/** The height in points of a list of blocks, set in a width in points: each line is about half its size wide, and lines are 1.3 sizes apart. */
function heightOf(blocks: Block[], width: number, bodyPt: number): number {
  const lines = (text: string, size: number, w: number) => Math.max(1, Math.ceil((text.length * size * 0.5) / Math.max(1, w))) * size * 1.3 + size * 0.5;
  let total = 0;
  for (const b of blocks) {
    if (b.type === 'text' || b.type === 'heading') total += lines(b.text, b.size ?? bodyPt, width);
    else if (b.type === 'bullets') for (const item of b.items) total += lines(item, bodyPt, width);
    else if (b.type === 'table') total += (b.rows.length + 1) * bodyPt * 1.8;
    else if (b.type === 'columns') {
      if (b.rows) for (const row of b.rows) total += Math.max(0, ...row.map((cell) => heightOf(cell, width / row.length, bodyPt)));
      else total += Math.max(0, ...b.cells.map((cell) => heightOf(cell, width / b.cells.length, bodyPt)));
    }
  }
  return total;
}

/** The paper's height either way up. Letter is the shorter of A4 and Letter upright, so the estimate holds for both. */
const PAGE_LANDSCAPE_HEIGHT_TWIPS = 11906;
const PAGE_PORTRAIT_HEIGHT_TWIPS = 15840;
const TWIPS_PER_INCH = 1440;

/** A heading's colour and alignment as the design sets them. */
function headingLook(ctx: WalkContext, tagged: boolean): { color?: string; align?: Align; bold?: boolean } {
  const { inherited } = ctx;
  // A heading takes the colour the design gives it, its own or one it inherits (even the board's own ink): Word's heading styles have
  // accent colours of their own, which must not replace the design's (V10 last, point 1).
  // Its weight is the design's too: a heading tag is bold in a browser, a line set large in a div or paragraph is not, and Word's
  // heading style is bold, so a heading of ordinary weight is written not bold (V10 last, point 5).
  const bold = inherited.bold ?? tagged;
  return { ...(inherited.color ? { color: inherited.color } : {}), ...(inherited.align && inherited.align !== 'left' ? { align: inherited.align } : {}), ...(bold ? {} : { bold: false }) };
}

/** The colour a block is written in, when the design sets one that differs from the board's own text colour. */
function colourOf(inherited: Inherited, ctx: WalkContext): string | undefined {
  return inherited.color && inherited.color !== ctx.rootColor ? inherited.color : undefined;
}

/**
 * Word does not draw a design's background shapes, so a colour chosen for a shape's page can be unreadable on the page that
 * remains. A text colour that does not read on the page is replaced by the page's own ink, which is what a reader sees.
 */
function readableOnPage(doc: DocumentModel): void {
  const base = themeFor(doc.theme);
  const page = normalise(doc.customTheme?.colors.page ?? base.colors.page);
  const ink = doc.customTheme?.colors.ink ?? base.colors.ink;
  // The design's ink first; if that does not read either, the plainest of black and white that does.
  const fix = (color: string | undefined, backdrop: string): string | undefined => (color && contrastOf(normalise(color), backdrop) < 4.5 ? fallbackOn(backdrop) : color);
  // A band or button is read against its own fill, with the same rule: the design's ink, else black or white.
  const fallbackOn = (backdrop: string) => [normalise(ink), '#FFFFFF', '#000000'].reduce((best, c) => (contrastOf(c, backdrop) > contrastOf(best, backdrop) ? c : best));
  for (const p of doc.pages ?? [])
    for (const b of p.blocks) if ((b.type === 'text' || b.type === 'heading') && b.color) {
      const own = b.type === 'text' ? (b.fill ?? b.runs?.find((r) => r.fill)?.fill) : undefined;
      b.color = fix(b.color, own ? normalise(own) : page);
    }
}

/**
 * The colour a board is drawn on: its root's background, or the background of a box that covers the whole board (a dark slide
 * drawn as a band over a light root). Undefined when neither sets one.
 */
export function boardFill(board: Board, tokens: Design['tokens']): string | undefined {
  const root = resolveColour(board.root.style['background-color'] ?? board.root.style.background, tokens);
  const cover = board.root.children.filter(isElement).find((c) => {
    if (c.hidden || !(resolveColour(c.style['background-color'] ?? c.style.background, tokens))) return false;
    const at = (key: 'left' | 'top' | 'width' | 'height') => /^(-?\d+(?:\.\d+)?)px$/.exec(c.style[key] ?? '')?.[1];
    const left = at('left') ?? '0';
    const top = at('top') ?? '0';
    const width = at('width');
    const height = at('height');
    return Number(left) <= 0 && Number(top) <= 0 && width !== undefined && height !== undefined && Number(width) >= board.w * 0.95 && Number(height) >= board.h * 0.95;
  });
  return cover ? resolveColour(cover.style['background-color'] ?? cover.style.background, tokens) : root;
}

/**
 * The blocks of a board shaded in its own colour: a text or heading with no colour of its own takes the board's ink, and any colour
 * that does not read on the shading is replaced by the plainer of black and white that does (V10 point 5).
 */
function inkFor(blocks: Block[], fill: string, ink: string | undefined): Block[] {
  const fallback = contrastOf('#FFFFFF', fill) >= contrastOf('#000000', fill) ? '#FFFFFF' : '#000000';
  const readable = (c: string | undefined): string | undefined => (!c ? undefined : contrastOf(normalise(c), fill) >= 4.5 ? normalise(c) : fallback);
  const inkOf = ink ? readable(ink) : undefined;
  return blocks.map((b): Block => {
    if (b.type === 'text' || b.type === 'heading') {
      const color = readable(b.color) ?? inkOf ?? fallback;
      return { ...b, color };
    }
    if (b.type === 'bullets') return { ...b, color: inkOf ?? fallback };
    if (b.type === 'columns') return { ...b, cells: b.cells.map((cell) => inkFor(cell, fill, ink)), ...(b.rows ? { rows: b.rows.map((r) => r.map((cell) => inkFor(cell, fill, ink))) } : {}) };
    return b;
  });
}

/** A #RRGGBB value from the writer's own colour, with the short form expanded. */
function normalise(color: string): string {
  const h = color.replace('#', '');
  return '#' + (h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6)).toUpperCase();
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

/** Visits an element in reading order. What it inherits (colour, alignment, weight) is set for its own words and its children. */
function collect(el: DesignElement, out: Block[], left: WordNotes, assets: Record<string, string>, pictures: Map<string, PictureInfo>, used: Set<string>, ctx: WalkContext): void {
  const saved = ctx.inherited;
  ctx.inherited = inheritedLook(saved, el, ctx.tokens, ctx.boardWidth, el === ctx.rootEl);
  try {
    const fill = bandFill(el, ctx);
    if (fill) {
      // The band's words are written inside it, so they do not shade themselves.
      const sub: Block[] = [];
      ctx.inherited = { ...ctx.inherited, fill: undefined, button: undefined };
      visit(el, sub, left, assets, pictures, used, ctx);
      if (sub.length) out.push({ type: 'columns', cells: [sub], fill });
      return;
    }
    visit(el, out, left, assets, pictures, used, ctx);
  } finally {
    ctx.inherited = saved;
  }
}

/** The look an element passes on: its own colour, alignment or weight where it sets one, otherwise what it inherited. */
function inheritedLook(parent: Inherited, el: DesignElement, tokens: Design['tokens'], boardWidth = 0, isRoot = false): Inherited {
  const color = resolveColour(el.style.color, tokens) ?? parent.color;
  const align = el.style['text-align'];
  const weight = el.style['font-weight'];
  const numeric = weight && /^\d+$/.test(weight) ? Number(weight) : undefined;
  const bold = weight === 'bold' || weight === 'bolder' || (numeric !== undefined && numeric >= 600) ? true : weight === 'normal' || (numeric !== undefined && numeric < 600) ? false : parent.bold;
  // A flex row centred along its main axis centres the words it holds (the drawn page centres them, as a button's label is).
  const centred = /(?:^|\s)(?:inline-)?flex$/.test(el.style.display ?? '') && el.style['justify-content'] === 'center';
  const left: Align | undefined = align === 'center' || centred ? 'center' : align === 'right' || align === 'end' ? 'right' : align === 'left' || align === 'start' ? 'left' : undefined;
  // A transparent element shows what is behind it, so it keeps the nearest background above it.
  const ownFill = resolveColour(el.style['background-color'] ?? el.style.background, tokens);
  const button = ownFill ? isButtonLike(el, boardWidth, tokens) : parent.button;
  // The board's own background is the page's, never a shading that its words inherit.
  return { px: ownPx(el) ?? parent.px, color, align: left ?? parent.align, bold, fill: isRoot ? undefined : ownFill ?? parent.fill, button };
}

/**
/** Whether a box spans half the board or more, from its width or from its left and right edges. */
function isWide(el: DesignElement, boardWidth: number): boolean {
  if (boardWidth <= 0) return false;
  const px = (key: string) => /^(\d+(?:\.\d+)?)px$/.exec(el.style[key] ?? '');
  const width = px('width');
  if (width) return Number(width[1]) >= boardWidth / 2;
  const left = px('left');
  const right = px('right');
  return left !== null && right !== null && boardWidth - Number(left[1]) - Number(right[1]) >= boardWidth / 2;
}

/**
 * A button, or a block with its own background that is inline (inline-block, inline-flex) or no wider than half the board. Its fill
 * is the shading of its words only, as a button is in the drawn page. A link with a background is a button, whatever its width.
 * Any other block that fills its row keeps its shading as a paragraph.
 */
function isButtonLike(el: DesignElement, boardWidth: number, tokens: Design['tokens']): boolean {
  if (!resolveColour(el.style['background-color'] ?? el.style.background, tokens)) return false;
  // A block that spans half the board or more is a band, not a button, whatever its tag (a full-width call to action).
  if (isWide(el, boardWidth)) return false;
  if (el.tag === 'button' || (el.tag === 'a' && el.attrs?.href) || /inline/.test(el.style.display ?? '')) return true;
  const px = /^(\d+(?:\.\d+)?)px$/.exec(el.style.width ?? '');
  return px !== null && boardWidth > 0 && Number(px[1]) < boardWidth / 2;
}

/** Whether a box draws a border (a line, a field, a box): a border with a width and a style, not a rounded corner. */
function hasRule(el: DesignElement): boolean {
  return Object.keys(el.style).some((k) => /^border/.test(k) && !/radius/.test(k) && /\b(solid|dashed|dotted|double)\b/.test(el.style[k] ?? ''));
}

/**
 * A band: a block with its own background and more than a line of words inside it (a footer bar, a coloured panel). Word shades
 * the whole block across the text width, with its words' own colours, as the drawn band is (V10 point 4). A button, a short block
 * and a block of words alone keep the shading they had.
 */
function bandFill(el: DesignElement, ctx: WalkContext): string | undefined {
  // The board's own root is the page, not a band (its colour is the board's fill, written once around the board).
  if (el === ctx.rootEl || el.hidden || ctx.skip?.has(el) || HEADING_LEVEL[el.tag] || INLINE.has(el.tag)) return undefined;
  if (['table', 'ul', 'ol', 'img', 'svg', 'button', 'a', 'li', 'tr', 'td', 'th', 'label', 'blockquote', 'pre', 'code'].includes(el.tag)) return undefined;
  // A block with one line of words keeps its shading as a paragraph, which already spans the width; two or more parts make a band.
  if (el.children.filter((c) => isElement(c) && !c.hidden && !INLINE.has(c.tag) && textOf(c).trim() !== '').length < 2) return undefined;
  const fill = resolveColour(el.style['background-color'] ?? el.style.background, ctx.tokens);
  if (!fill || fill === ctx.rootFill || isButtonLike(el, ctx.boardWidth, ctx.tokens)) return undefined;
  return fill;
}

/** The colour, alignment and weight a text block carries, left out where the design sets none. */
function lookOf(ctx: WalkContext): { color?: string; align?: Align; bold?: boolean; fill?: string } {
  const { inherited } = ctx;
  const fill = inherited.fill && inherited.fill !== ctx.rootFill ? inherited.fill : undefined;
  return { ...(colourOf(inherited, ctx) ? { color: colourOf(inherited, ctx) } : {}), ...(inherited.align && inherited.align !== 'left' ? { align: inherited.align } : {}), ...(inherited.bold ? { bold: true } : {}), ...(fill ? { fill } : {}) };
}

function visit(el: DesignElement, out: Block[], left: WordNotes, assets: Record<string, string>, pictures: Map<string, PictureInfo>, used: Set<string>, ctx: WalkContext): void {
  if (ctx.skip?.has(el)) return;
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
    // A heading set at a size of its own takes the level that size stands for; otherwise its tag decides.
    const level = headingBySize(el, ctx, true) ?? heading;
    if (text) out.push({ type: 'heading', text, level, ...headingLook(ctx, true), ...headingSize(el, ctx) });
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
    const look = tableLook(sections.filter((c) => c.tag === 'tr' && !c.hidden), ctx.tokens);
    if (header.length) out.push({ type: 'table', header, rows: body, ...(look ? { look } : {}) });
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
  // Two or three parts side by side (a flex or grid row of words or pictures) are one row of a table with no lines. Anything more
  // goes in reading order, as before. The check runs before any part is walked, so no note is counted twice.
  const row = sideBySide(el, ctx);
  if (row) {
    const cells = row.parts.map((part) => {
      const sub: Block[] = [];
      collect(part, sub, left, assets, pictures, used, ctx);
      return sub;
    });
    out.push({ type: 'columns', cells, ...(row.shares ? { shares: row.shares } : {}), ...(row.gap !== undefined ? { gap: row.gap } : {}) });
    return;
  }
  // Text that is set large and has nothing but words inside it is a heading, as a heading tag would be.
  const level = headingBySize(el, ctx);
  // A long line set large is a lead paragraph, not a heading: only a short line (60 characters or fewer) of large words is taken as one.
  if (level && inlineText(el).text && inlineText(el).text.length <= 60) {
    out.push({ type: 'heading', text: inlineText(el).text, level, ...headingLook(ctx, false), ...headingSize(el, ctx) });
    return;
  }
  if (isText(el)) {
    const { text, runs } = inlineText(el);
    // A button is a word with its link: its address goes on every run, so the word stays a link in Word.
    const buttonish = ctx.inherited.button === true && ctx.inherited.fill !== undefined;
    const href = el.tag === 'button' || buttonish ? el.attrs?.href : undefined;
    const look = lookOf(ctx);
    if (buttonish && text) {
      // The button's fill shades its words only, not the whole line, and a link keeps its ink on that fill.
      const { fill, ...rest } = look;
      const linked = (runs ?? [{ text }]).map((r) => ({ ...r, ...(href ? { href } : {}), ...(fill ? { fill } : {}) }));
      out.push({ type: 'text', text, runs: linked, ...rest, ...textSizeOf(el, ctx) });
      return;
    }
    // An outlined button or link (a border, no fill) keeps its line round its words, as Word's run border.
    const outline = outlineOf(el, ctx);
    if (outline && text) {
      out.push({ type: 'text', text, runs: (runs ?? [{ text }]).map((r) => ({ ...r, outline })), ...look, ...textSizeOf(el, ctx) });
      return;
    }
    if (text) out.push({ type: 'text', text, ...(runs ? { runs } : {}), ...look, ...textSizeOf(el, ctx) });
    return;
  }
  // An empty box is a shape or room, not text. A box with a border and a height is a space to write in (a form's field, a notes
  // box): Word keeps that room as blank lines. A box with a colour and no words is a shape, which Word does not draw: it is left out
  // (and counted in the notes). Any other empty box is room on the drawn page, which Word does not need.
  if (!el.children.length) {
    const height = /^(\d+(?:\.\d+)?)px$/.exec(el.style.height ?? '');
    if (hasRule(el) && height && Number(height[1]) >= 20) {
      const lines = Math.min(20, Math.max(1, Math.round(Number(height[1]) / 24)));
      for (let i = 0; i < lines; i++) out.push({ type: 'text', text: '\u00a0' });
    } else if (resolveColour(el.style['background-color'] ?? el.style.background, ctx.tokens)) left.shapes = (left.shapes ?? 0) + 1;
    return;
  }
  // A container: its own words first, then its children in order. A container with boxes placed by hand reads them by place.
  const own = directTextOf(el);
  if (own) out.push({ type: 'text', text: own, ...lookOf(ctx), ...textSizeOf(el, ctx) });
  const kids = inPlaceOrder(drawnChildren(el));
  for (let i = 0; i < kids.length; i++) {
    const child = kids[i]!;
    if (!isElement(child)) continue;
    // Rows that each have a rule under them (a design's own table, built from rows) are written as one table.
    const rows = ruledRowsAt(kids, i, ctx);
    if (rows) {
      out.push(rowTable(rows, { left, assets, pictures, used, ctx }));
      i += rows.length - 1;
      continue;
    }
    // Boxes placed by hand side by side on one line (a number and its words, two columns) are one row, as the drawn page shows
    // them. A box placed by hand is tested on its own, so a footer placed by its bottom edge does not stop the row (V10 last, point 3).
    if (placedAt(child)) {
      const row = placedRowAt(kids, i, el, ctx);
      if (row) {
        const cells = walkRowCells(el, row.parts, { left, assets, pictures, used, ctx });
        out.push({ type: 'columns', cells, shares: row.shares });
        i += row.parts.length - 1;
        continue;
      }
    }
    // Side-by-side rows that follow each other are one grid, with one set of column widths.
    const grid = sideRowsAt(kids, i, ctx);
    if (grid) {
      out.push(sideGrid(grid.rows, grid.infos, { left, assets, pictures, used, ctx }));
      i += grid.rows.length - 1;
      continue;
    }
    collect(child, out, left, assets, pictures, used, ctx);
  }
}

/**
 * A container's children in the order they are drawn: a flex row's by `order`, reversed for a reversed row or column. Hidden
 * children keep their place (a hidden paragraph still gives up the blocks the browser moves out of it).
 */
function drawnChildren(el: DesignElement): DesignNode[] {
  const els = el.children.filter(isElement);
  if (!/(?:^|\s)(?:inline-)?flex$/.test(el.style.display ?? '')) return el.children as DesignNode[];
  const ordered = els.map((c, i) => ({ c, i, o: Number(c.style.order ?? 0) || 0 })).sort((a, b) => a.o - b.o || a.i - b.i).map((x) => x.c);
  return /reverse/.test(el.style['flex-direction'] ?? '') ? ordered.reverse() : ordered;
}

/** A box placed by hand: its left, top and height in CSS pixels (a height of 24 when it sets none). */
function placedAt(e: DesignElement): { l: number; t: number; h: number } | undefined {
  // A position of zero may be written without its unit (left: 0).
  const px = (key: 'left' | 'top' | 'height') => {
    const m = /^(-?\d+(?:\.\d+)?)(?:px)?$/.exec((e.style[key] ?? '').trim());
    return m ? Number(m[1]) : undefined;
  };
  const l = px('left');
  const t = px('top');
  return l !== undefined && t !== undefined ? { l, t, h: px('height') ?? 24 } : undefined;
}

/**
 * Two or three placed boxes that overlap one line, and each hold words or a picture, are one row: the column of each runs from its
 * left edge to the next box's. The first box starts the row; the rest are the boxes that overlap it, from left to right.
 */
function placedRowAt(kids: DesignNode[], at: number, container: DesignElement, ctx: WalkContext): { parts: DesignElement[]; shares: number[] } | undefined {
  const first = kids[at];
  if (!first || !isElement(first) || first.hidden || !holdsWords(first)) return undefined;
  const a = placedAt(first);
  if (!a) return undefined;
  const group: { el: DesignElement; p: { l: number; t: number; h: number } }[] = [{ el: first, p: a }];
  for (let j = at + 1; j < kids.length && group.length < 3; j++) {
    const next = kids[j]!;
    if (!isElement(next)) continue;
    const b = placedAt(next);
    if (!b || next.hidden || !holdsWords(next) || b.t >= a.t + a.h || a.t >= b.t + b.h) break;
    group.push({ el: next, p: b });
  }
  if (group.length < 2 || !group.every((g) => isBlockPart(g.el, 0))) return undefined;
  const row = [...group].sort((x, y) => x.p.l - y.p.l);
  const width = /^(\d+(?:\.\d+)?)px$/.exec(container.style.width ?? '');
  const right = width ? Number(width[1]) : ctx.boardWidth;
  const shares = row.map((g, k) => {
    if (k < row.length - 1) return row[k + 1]!.p.l - g.p.l;
    const own = /^(\d+(?:\.\d+)?)px$/.exec(g.el.style.width ?? '');
    return own ? Number(own[1]) : right - g.p.l;
  });
  if (shares.some((v) => !(v > 0))) return undefined;
  return { parts: row.map((g) => g.el), shares };
}

/** A box that holds words or a picture (a shape with no words holds neither). */
function holdsWords(e: DesignElement): boolean {
  return e.tag === 'img' || textOf(e).trim() !== '';
}

/** The visible parts of a row (or of a container), in the order they are drawn. */
function partsOf(el: DesignElement): DesignElement[] {
  return drawnChildren(el).filter(isElement).filter((c) => !c.hidden);
}

/** A flex row (not a column) with a rule under it, of two to six parts that are words. */
function isRuledRow(el: DesignElement, ctx: WalkContext): boolean {
  if (el.hidden || ctx.skip?.has(el)) return false;
  if (!/(?:^|\s)(?:inline-)?flex$/.test(el.style.display ?? '') || /column/.test(el.style['flex-direction'] ?? '')) return false;
  if (!(el.style['border-bottom'] ?? el.style['border-top'] ?? el.style.border)) return false;
  const parts = partsOf(el);
  return parts.length >= 2 && parts.length <= 6 && parts.every((p) => !p.hidden && isBlockPart(p, 0));
}

/**
 * The rows of one table starting at `at`: two or more consecutive ruled rows with the same number of parts. Undefined when
 * the element at `at` is not such a row or stands alone. Whitespace between rows is skipped.
 */
function ruledRowsAt(kids: DesignNode[], at: number, ctx: WalkContext): DesignElement[] | undefined {
  const first = kids[at];
  if (!first || !isElement(first) || !isRuledRow(first, ctx)) return undefined;
  const count = partsOf(first).length;
  const rows: DesignElement[] = [first];
  for (let j = at + 1; j < kids.length; j++) {
    const next = kids[j]!;
    if (!isElement(next)) {
      if (next.text.trim() === '') continue;
      break;
    }
    if (!isRuledRow(next, ctx) || partsOf(next).length !== count) break;
    rows.push(next);
  }
  return rows.length >= 2 ? rows : undefined;
}

/** The rule colour a row (or a footer) draws, from its bottom, top or whole border. */
function ruleOf(el: DesignElement, tokens: Design['tokens']): string | undefined {
  const border = el.style['border-bottom'] ?? el.style['border-top'] ?? el.style.border;
  const rule = border ? /(var\([^)]*\)|#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))/.exec(border) : null;
  return rule ? resolveColour(rule[1], tokens) : undefined;
}

/** A row's padding above and below, in CSS pixels, when the design sets it in pixels. */
function padOf(el: DesignElement): number | undefined {
  const m = /^(\d+(?:\.\d+)?)px/.exec((el.style['padding-top'] ?? el.style.padding ?? '').trim());
  return m ? Number(m[1]) : undefined;
}

/** Whether the first row is a header: it is set apart from the rows below by its weight, colour, size or background. */
function headerIsApart(head: DesignElement, body: DesignElement[], headParts: DesignElement[], bodyParts: DesignElement[]): boolean {
  const key = (e: DesignElement) => [e.style['font-weight'], e.style.color, e.style['background-color'] ?? e.style.background, e.style['font-size'], e.style['font-family']].map((v) => (v ?? '').trim()).join('|');
  if (!bodyParts.length) return false;
  if (key(head) !== key(body[0]!)) return true;
  return headParts.some((p, i) => bodyParts[i] !== undefined && key(p) !== key(bodyParts[i]!));
}

/**
 * Rows with a rule under each (a design's own table, built from rows). When the first row is set apart it is the header of one
 * table. Otherwise it is a list of facts: one grid with a rule under each row and no header, each cell keeping its own look
 * (V10 point 3).
 */
function rowTable(rows: DesignElement[], walk: Walk): Block {
  const tokens = walk.ctx.tokens;
  const [head, ...body] = rows.map(partsOf);
  const rule = ruleOf(rows[0]!, tokens);
  const pad = padOf(rows[0]!);
  if (!headerIsApart(rows[0]!, rows.slice(1), head!, body[0] ?? [])) {
    const infos: SideRow[] = rows.map((r) => ({ parts: partsOf(r), sized: rowShares(r) !== undefined, shares: rowShares(r), between: lastPartRight(r) }));
    const cells = rows.map((r, k) => walkRowCells(r, infos[k]!.parts, walk));
    if (infos[0]!.between) for (const r of cells) {
      for (const b of r[r.length - 1] ?? []) if (b.type === 'text' && !b.align) b.align = 'right';
    }
    return { type: 'columns', cells: cells[0]!, rows: cells, shares: gridShares(infos), ...(rule ? { rule } : {}), rowPad: pad ?? 0 };
  }
  const look: TableLook = { rowRules: true };
  if (rule) look.rule = rule;
  if (pad !== undefined) look.rowPad = pad;
  const px = head!.map((p) => /^(\d+(?:\.\d+)?)px$/.exec(p.style.width ?? ''));
  const grow = head!.map((p) => /^(\d+(?:\.\d+)?)/.exec(p.style.flex ?? ''));
  if (head!.length > 1 && px.every((m) => m)) look.widths = px.map((m) => Number(m![1]));
  else if (head!.length > 1 && grow.every((m) => m)) look.widths = grow.map((m) => Number(m![1]));
  const align = head!.map((p, i) => {
    const a = (p.style['text-align'] ?? body[0]?.[i]?.style['text-align'] ?? '').trim();
    return a === 'center' || a === 'right' || a === 'left' ? a : undefined;
  });
  if (align.some((a) => a)) look.align = align.map((a) => (a ?? 'left') as Align);
  return { type: 'table', header: head!.map((p) => inlineText(p).text), rows: body.map((r) => r.map((p) => inlineText(p).text)), look };
}

/** The widths a row's parts ask for in the design, or undefined when it asks for none. */
function rowShares(row: DesignElement): number[] | undefined {
  const parts = partsOf(row);
  const px = parts.map((p) => /^(\d+(?:\.\d+)?)px$/.exec(p.style.width ?? ''));
  if (px.every((m) => m) && parts.length > 1) return px.map((m) => Number(m![1]));
  const grow = parts.map((p) => /^(\d+(?:\.\d+)?)/.exec(p.style.flex ?? ''));
  if (grow.every((m) => m) && parts.length > 1) return grow.map((m) => Number(m![1]));
  return undefined;
}

/** Whether the last part of a row sits at the right edge (its row spreads its parts apart). */
function lastPartRight(row: DesignElement): boolean {
  return /space-between/.test(row.style['justify-content'] ?? '');
}

/** A grid of side-by-side rows: one table with the widths the rows share, and the design's gap and alignment. */
function sideGrid(rows: DesignElement[], infos: SideRow[], walk: Walk): Block {
  const shares = gridShares(infos);
  const cells = rows.map((r, k) => walkRowCells(r, infos[k]!.parts, walk));
  const between = infos[0]!.between === true;
  if (between) for (const r of cells) {
    const last = r[r.length - 1];
    for (const b of last ?? []) if (b.type === 'text' && !b.align) b.align = 'right';
  }
  const gap = infos[0]!.gap;
  return { type: 'columns', cells: cells[0]!, rows: cells, shares, ...(gap !== undefined ? { gap } : {}) };
}

/** A design's own footer with its page number ("Page 1 of 1", or "1 / 5") and its other words, or undefined. */
function footerOf(root: DesignElement, tokens: Design['tokens']): { el: DesignElement; footer: NonNullable<DocumentModel['footer']> } | undefined {
  let found: { el: DesignElement; footer: NonNullable<DocumentModel['footer']> } | undefined;
  const walk = (el: DesignElement) => {
    for (const child of el.children) {
      if (!isElement(child) || child.hidden) continue;
      const parts = partsOf(child).filter((p) => !p.hidden);
      if (parts.length >= 2 && parts.every(isText)) {
        const texts = parts.map((p) => inlineText(p).text.trim());
        const numbered = texts.findIndex((t) => /^Page \d+( of \d+)?$/.test(t) || /^\d+ \/ \d+$/.test(t));
        const rest = texts.filter((_, i) => i !== numbered).filter(Boolean);
        if (numbered >= 0 && rest.length) {
          const left = rest.join(' ');
          const rule = ruleOf(child, tokens);
          found = { el: child, footer: { left, page: /\//.test(texts[numbered]!) ? 'slash' : 'page-of', ...(rule ? { rule } : {}) } };
        }
      }
      walk(child);
    }
  };
  walk(root);
  return found;
}

/** The narrowest a side-by-side part may be, in CSS pixels: about 25 characters of body text. */
const MIN_PART_PX = 200;

/** The length in characters of each line of words in a part: each text element is one line. */
function linesOf(el: DesignElement): number[] {
  if (isText(el)) return [textOf(el).length];
  return partsOf(el).flatMap((c) => linesOf(c));
}

/** Whether a part of a side-by-side row is a short block: words, a picture, or a few blocks of words with no art in them. */
function isBlockPart(p: DesignElement, depth: number): boolean {
  if (p.hidden) return true;
  if (isText(p)) return true;
  if (p.tag === 'img') return ASSET_SRC.test(p.attrs?.src ?? '');
  if (!['div', 'section', 'article', 'header', 'footer', 'nav', 'aside', 'figure', 'main', 'ul', 'ol'].includes(p.tag) || depth >= 3) return false;
  if (textOf(p).split(/\s+/).filter(Boolean).length > 60) return false;
  return partsOf(p).every((c) => isBlockPart(c, depth + 1));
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

/**
 * The heading level a large line of text stands for, or undefined. The line is judged against the board: its size over the board's
 * ordinary text, and whether other lines share its size (several lines of one size are body text, as a list is). A heading tag
 * keeps its level, so only its size is read (`tagged`). Only a container with inline words only is judged.
 */
function headingBySize(el: DesignElement, ctx: WalkContext, tagged = false): 1 | 2 | 3 | undefined {
  if (el.children.some((c) => isElement(c) && !INLINE.has(c.tag))) return undefined;
  // A quotation, code or a link set large is not a heading, whatever its size.
  if (['blockquote', 'pre', 'code', 'a', 'label', 'button'].includes(el.tag)) return undefined;
  const px = ownPx(el);
  if (px === undefined) return undefined;
  const ratio = px / (ctx.profile?.body ?? BROWSER_BODY_PX);
  if (ratio <= HEADING_RATIO) return undefined;
  if (!tagged && (ctx.profile?.lines.get(px) ?? 0) > SHARED_SIZE_LINES) return undefined;
  if (ratio >= 2.2) return 1;
  if (ratio >= 1.6) return 2;
  return 3;
}

/** The colour of a line round an outlined button or link: a border and no background (V10 point 8), or undefined. */
function outlineOf(el: DesignElement, ctx: WalkContext): string | undefined {
  if (!(el.tag === 'button' || el.tag === 'a' || el.tag === 'span' || /inline/.test(el.style.display ?? ''))) return undefined;
  if (resolveColour(el.style['background-color'] ?? el.style.background, ctx.tokens)) return undefined;
  if (!hasRule(el)) return undefined;
  const border = el.style.border ?? el.style['border-top'] ?? el.style['border-bottom'] ?? el.style['border-left'] ?? el.style['border-right'] ?? '';
  const rule = /(var\([^)]*\)|#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))/.exec(border);
  return rule ? resolveColour(rule[1], ctx.tokens) : undefined;
}

/** The size a text line keeps in Word when the design sets it clearly larger than the board's ordinary text (scaled as a heading is). */
function textSizeOf(el: DesignElement, ctx: WalkContext): { size?: number } {
  if (ctx.sizeEveryLine && ctx.ptPerPx) return headingSize(el, ctx);
  // A button or band with its own background or outline keeps the size its words have in the design, scaled as the board is and not
  // lifted to the body size, as every button on the board does (V10 last, point 5).
  if (ctx.ptPerPx && (resolveColour(el.style['background-color'] ?? el.style.background, ctx.tokens) || outlineOf(el, ctx))) return { size: scaledPt(ctx.inherited.px ?? BROWSER_BODY_PX, ctx) };
  const px = ownPx(el);
  if (px === undefined || !ctx.ptPerPx || !ctx.bodyPt || !ctx.profile) return {};
  if (px / ctx.profile.body <= LARGE_TEXT_RATIO) return {};
  return headingSize(el, ctx);
}

/**
 * A row whose parts sit side by side: a flex row (not a column) or a grid with columns, of two or three visible parts that are each
 * words or a picture. The parts' widths, where the design sets them, are the shares. Undefined for any other element.
 */
function sideBySide(el: DesignElement, ctx: WalkContext): SideRow | undefined {
  const display = el.style.display ?? '';
  const flex = /(?:^|\s)(?:inline-)?flex$/.test(display) && !/column/.test(el.style['flex-direction'] ?? '');
  const grid = /(?:^|\s)(?:inline-)?grid$/.test(display) && /\s/.test((el.style['grid-template-columns'] ?? '').trim());
  if (!flex && !grid) return undefined;
  const parts = partsOf(el);
  if (parts.length < 2 || parts.length > 6) return undefined;
  if (!parts.every((p) => isBlockPart(p, 0))) return undefined;
  const px = parts.map((p) => /^(\d+(?:\.\d+)?)px$/.exec(p.style.width ?? ''));
  const pct = parts.map((p) => /^(\d+(?:\.\d+)?)%$/.exec(p.style.width ?? ''));
  const fr = (el.style['grid-template-columns'] ?? '').trim().split(/\s+/).map((t) => /^(\d+(?:\.\d+)?)fr$/.exec(t));
  const grow = parts.map((p) => /^(\d+(?:\.\d+)?)/.exec(p.style.flex ?? ''));
  let shares: number[] | undefined;
  if (px.every((m) => m)) shares = px.map((m) => Number(m![1]));
  else if (pct.every((m) => m)) shares = pct.map((m) => Number(m![1]));
  else if (grid && fr.length === parts.length && fr.every((m) => m)) shares = fr.map((m) => Number(m![1]));
  else if (flex && grow.every((m) => m)) shares = grow.map((m) => Number(m![1]));
  else if (px.some((m) => m) && ctx.boardWidth > 0) {
    // Some parts have a width in pixels and the rest grow: the rest take what is left of the board's width.
    const fixed = px.reduce((sum, m) => sum + (m ? Number(m[1]) : 0), 0);
    shares = px.map((m) => (m ? Number(m[1]) : Math.max(8, ctx.boardWidth - fixed) / Math.max(1, px.filter((x) => !x).length)));
  }
  const sized = shares !== undefined;
  // More than three parts stand side by side only when the design gives every part a width (a bottom menu's tabs, a table's columns),
  // and four are short words at most when they have none: an unsized row of four keeps reading order.
  if (parts.length > 3 && !sized) return undefined;
  if (parts.length === 4 && !sized) return undefined;
  // A row the design gives no widths to is shared by what each part holds, as a row of content-sized parts is drawn: each part takes
  // the width of its widest line, so a short word beside a long line keeps its own width (V10 last, point 2 and the title beside a fact).
  if (!shares) shares = parts.map((p) => naturalWidth(p, BROWSER_BODY_PX));
  // A line of long text in a part narrower than about 25 characters would break every line, so such a row keeps reading order.
  const total = shares.reduce((a, b) => a + b, 0);
  if (ctx.boardWidth > 0 && total > 0 && parts.some((p, i) => Math.max(0, ...linesOf(p)) > 25 && (shares[i]! / total) * ctx.boardWidth < MIN_PART_PX)) return undefined;
  const gapPx = /^(\d+(?:\.\d+)?)px$/.exec((el.style.gap ?? el.style['column-gap'] ?? '').trim());
  const between = /space-between/.test(el.style['justify-content'] ?? '');
  return { parts, shares, sized, ...(gapPx ? { gap: Number(gapPx[1]) } : {}), ...(between ? { between } : {}) };
}

/** A row whose parts sit side by side: its visible parts, the widths to share them by, and whether the design set those widths. */
interface SideRow {
  parts: DesignElement[];
  shares?: number[];
  /** True when the design gives the parts widths (pixels, percentages, fractions or flex shares). */
  sized?: boolean;
  /** The design's gap after each part, in CSS pixels. */
  gap?: number;
  /** The parts are spread across the row (space-between): the last part sits at the right edge. */
  between?: boolean;
}

/** The widths of rows one above another: the design's own widths, else the widest content of each column across the rows. */
function gridShares(rows: SideRow[]): number[] {
  const first = rows[0]!;
  if (first.sized && first.shares) return first.shares;
  return first.parts.map((_, i) => Math.max(...rows.map((r) => naturalWidth(r.parts[i]!, BROWSER_BODY_PX))));
}

/**
 * The width a part needs for its widest line, in CSS pixels' worth of characters: each character counts as about half its font size.
 * A part with no words still takes a small width, so it keeps its place in the row.
 */
function naturalWidth(el: DesignElement, px: number): number {
  const own = ownPx(el) ?? px;
  const blocks = el.children.filter(isElement).filter((c) => !c.hidden && !INLINE.has(c.tag));
  const inlineChars = el.children.reduce((sum, c) => sum + (isElement(c) ? 0 : c.text.trim().length), 0);
  const inlineEls = el.children.filter(isElement).filter((c) => !c.hidden && INLINE.has(c.tag)).reduce((sum, c) => sum + textOf(c).trim().length, 0);
  const own0 = (inlineChars + inlineEls) * own * 0.5;
  return Math.max(own0, ...blocks.map((c) => naturalWidth(c, own)), own * 2);
}

/**
 * Rows that follow each other, each a side-by-side row of the same number of parts with the same widths (or, where the design
 * gives none, the same kind of content), are one grid: one table with one set of column widths (V10 point 2). Undefined when fewer
 * than two rows join.
 */
function sideRowsAt(kids: DesignNode[], at: number, ctx: WalkContext): { rows: DesignElement[]; infos: SideRow[] } | undefined {
  const first = kids[at];
  if (!first || !isElement(first) || first.hidden || ctx.skip?.has(first) || isRuledRow(first, ctx)) return undefined;
  const info = sideBySide(first, ctx);
  if (!info) return undefined;
  const rows = [first];
  const infos = [info];
  for (let j = at + 1; j < kids.length; j++) {
    const next = kids[j]!;
    if (!isElement(next)) {
      if (next.text.trim() === '') continue;
      break;
    }
    if (next.hidden || ctx.skip?.has(next) || isRuledRow(next, ctx)) break;
    const ni = sideBySide(next, ctx);
    if (!ni || ni.parts.length !== info.parts.length || ni.between !== info.between) break;
    // Rows with widths of the design must have the same proportions; rows with none join by their content.
    if (info.sized && ni.sized && info.shares && ni.shares) {
      const a = info.shares.reduce((x, y) => x + y, 0);
      const b = ni.shares.reduce((x, y) => x + y, 0);
      if (ni.shares.some((v, k) => Math.abs(v / b - info.shares![k]! / a) > 0.1)) break;
    } else if (info.sized !== ni.sized) break;
    rows.push(next);
    infos.push(ni);
  }
  return rows.length >= 2 ? { rows, infos } : undefined;
}

/** The cells of one side-by-side row, each part walked with the row's own look (colour, alignment, weight). */
function walkRowCells(row: DesignElement, parts: DesignElement[], walk: Walk): Block[][] {
  const saved = walk.ctx.inherited;
  walk.ctx.inherited = inheritedLook(saved, row, walk.ctx.tokens, walk.ctx.boardWidth);
  try {
    return parts.map((part) => {
      const sub: Block[] = [];
      collect(part, sub, walk.left, walk.assets, walk.pictures, walk.used, walk.ctx);
      return sub;
    });
  } finally {
    walk.ctx.inherited = saved;
  }
}

/** The walk's shared state, passed to the row helpers. */
interface Walk {
  left: WordNotes;
  assets: Record<string, string>;
  pictures: Map<string, PictureInfo>;
  used: Set<string>;
  ctx: WalkContext;
}

/**
 * A table's own look from its first two rows: the header's fill and ink (none when it has none), the rule colour, the column
 * widths (as shares, when every column has a width) and each column's alignment. Undefined when the design sets none of them.
 */
function tableLook(rowEls: DesignElement[], tokens: Design['tokens']): TableLook | undefined {
  const cellsOf = (tr: DesignElement | undefined) => (tr ? tr.children.filter(isElement).filter((c) => !c.hidden) : []);
  const headCells = cellsOf(rowEls[0]);
  const firstBody = cellsOf(rowEls[1]);
  const styled = [...headCells, ...firstBody];
  const look: TableLook = {};
  const fill = resolveColour(headCells.map((c) => c.style['background-color'] ?? c.style.background).find((v) => v) ?? rowEls[0]?.style['background-color'], tokens);
  if (fill) look.headFill = fill;
  const ink = resolveColour(headCells.map((c) => c.style.color).find((v) => v), tokens);
  if (ink) look.headInk = ink;
  const border = styled.map((c) => c.style['border-bottom'] ?? c.style['border-top'] ?? c.style.border).find((v) => v);
  const rule = border ? /(var\([^)]*\)|#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))/.exec(border) : null;
  const ruleColour = rule ? resolveColour(rule[1], tokens) : undefined;
  if (ruleColour) look.rule = ruleColour;
  const px = headCells.map((c) => /^(\d+(?:\.\d+)?)px$/.exec(c.style.width ?? ''));
  if (headCells.length > 1 && px.every((m) => m)) look.widths = px.map((m) => Number(m![1]));
  const align = headCells.map((c, i) => {
    const a = (c.style['text-align'] ?? firstBody[i]?.style['text-align'] ?? '').trim();
    return a === 'center' || a === 'right' || a === 'left' ? a : undefined;
  });
  // A column the design does not align is left-aligned, as Word sets it; the look is kept only when some column is aligned.
  if (align.some((a) => a)) look.align = align.map((a) => (a ?? 'left') as Align);
  return Object.keys(look).length ? look : undefined;
}

/** A size in points for a line drawn at `px` pixels on a landscape board: the text width's share of the board, at least the page's least size. */
function scaledPt(px: number, ctx: WalkContext): number {
  return Math.max(LANDSCAPE_MIN_PT, Math.round(px * (ctx.ptPerPx ?? 1) * 2) / 2);
}

/**
 * A heading's size on the page: its size on the board, scaled from the board's width to the text width, and kept between the
 * body size (1 times) and four times it. Nothing when the element sets no size of its own (the level's style then decides).
 */
function headingSize(el: DesignElement, ctx: WalkContext): { size?: number } {
  // Every line is scaled from the size it draws at, with the least size of the page; upright, no more than four times the body size.
  if (ctx.sizeEveryLine && ctx.ptPerPx) {
    const size = scaledPt(ctx.inherited.px ?? BROWSER_BODY_PX, ctx);
    return { size: ctx.portrait && ctx.bodyPt ? Math.min(4 * ctx.bodyPt, size) : size };
  }
  const px = /^(\d+(?:\.\d+)?)px$/.exec(el.style['font-size'] ?? '');
  if (!px || !ctx.ptPerPx || !ctx.bodyPt) return {};
  const body = ctx.bodyPt;
  const pt = Math.min(4 * body, Math.max(body, Number(px[1]) * ctx.ptPerPx));
  return { size: Math.round(pt * 2) / 2 };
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
    // A line break separates two lines of words, so it is a space in the words (the drawn page has two lines, not one run-on word).
    if (node.tag === 'br') {
      runs.push({ text: ' ', ...look });
      return;
    }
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
    const m = /^(-?\d+(?:\.\d+)?)(?:px)?$/.exec((e.style[key] ?? '').trim());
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
  if (left.shapes) notes.push(`${left.shapes} ${left.shapes === 1 ? 'shape' : 'shapes'} with no words ${left.shapes === 1 ? 'was' : 'were'} left out, because Word draws words and pictures only.`);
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
