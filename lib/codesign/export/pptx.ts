/**
 * PowerPoint from measured boxes: one slide per board. Text stays text in boxes placed where the browser drew it; solid
 * backgrounds become shapes; pictures stay pictures. What cannot stay editable (an svg, a rounded shape, words mixed with
 * other words in a box) is drawn as a picture of that element, and the report names each one.
 */
import PptxGenJS from 'pptxgenjs';
import type { Browser, Page } from 'playwright';
import { closeBrowser, MEASURE_IN_PAGE, openBrowser, settlePage, takePicture } from '../look/draw';
import type { BoardBoxes, Design, DesignElement } from '../types';
import { directTextOf, isElement, walkVisible, type Visit } from '../checks/context';
import { parseColour, resolveColour, toHex } from '../checks/colour';
import { designHtml } from './html';
import { officeFontDesign } from './officeFonts';
import { addNativeChart } from './nativeChart';
import { loadDesignPictures } from '../look/pictures-of';

export interface PptxPicture {
  board: string;
  element: string;
  reason: string;
}

export interface PptxReport {
  slides: number;
  textBoxes: number;
  shapes: number;
  charts: number;
  pictures: PptxPicture[];
}

export interface PptxOptions {
  assets?: Record<string, string>;
  browser?: Browser;
}

const PX_PER_INCH = 96;
const PT_PER_PX = 0.75;

export async function exportPptx(source: Design, boardIds: string[], options: PptxOptions = {}): Promise<{ bytes: Buffer; report: PptxReport }> {
  // One font per role, so the measured boxes and the drawn file use the same names.
  const design = officeFontDesign(source);
  // The design's own pictures are read from the store when the caller passes none.
  const assets = options.assets ?? (await loadDesignPictures(source)).urls;
  const owned = options.browser ? undefined : await openBrowser();
  const browser = options.browser ?? owned!;
  const report: PptxReport = { slides: 0, textBoxes: 0, shapes: 0, charts: 0, pictures: [] };
  const pptx = new PptxGenJS();
  try {
    for (const id of boardIds) {
      const board = design.boards.find((b) => b.id === id);
      if (!board) throw new Error(`There is no board "${id}".`);
      pptx.defineLayout({ name: `BOARD_${board.w}x${board.h}`, width: board.w / PX_PER_INCH, height: board.h / PX_PER_INCH });
      pptx.layout = `BOARD_${board.w}x${board.h}`;
      const slide = pptx.addSlide();
      report.slides += 1;
      if (board.notes) slide.addNotes(board.notes);
      const page = await browser.newPage({ viewport: { width: Math.round(board.w), height: Math.round(board.h) } });
      try {
        await page.setContent(designHtml(design, [id], { assets }), { waitUntil: 'load' });
        await settlePage(page);
        const measured = (await page.evaluate(MEASURE_IN_PAGE)) as BoardBoxes['boxes'];
        const inTable = new Set<string>();
        for (const visit of walkVisible(board.root)) {
          if (inTable.has(visit.el.id)) continue;
          const box = measured[visit.el.id];
          if (!box) continue;
          if (visit.el.chart) {
            // A chart with its numbers is one native PowerPoint chart, so its values and labels are edited there.
            writeNativeChart(pptx, slide, visit.el, measured, design);
            report.charts += 1;
            markCells(visit.el, inTable);
            continue;
          }
          if (visit.el.tag === 'table') {
            // A table is one native PowerPoint table, so its cells are edited there and not placed again as text.
            writeNativeTable(slide, visit.el, measured, design, report);
            markCells(visit.el, inTable);
            continue;
          }
          await placeElement({ design, board: id, visit, box, page, slide, pptx, report, assets });
        }
      } finally {
        await page.close();
      }
    }
    const bytes = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;
    return { bytes, report };
  } finally {
    await closeBrowser(owned);
  }
}

type Box = BoardBoxes['boxes'][string];

/** The words inside an element, in order. A box set to keep its line breaks keeps each line on its own line. */
function textLinesOf(el: DesignElement): string {
  if (el.style['white-space'] !== 'pre-line') return directTextOf(el);
  return el.children
    .filter((c): c is { text: string } => !isElement(c))
    .map((c) => c.text)
    .join('\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * Letters that need an East Asian face: Kana, Han and the CJK marks, then Hangul. Each is given a face that ships with Windows Office
 * (Yu Gothic for Japanese and Chinese, Malgun Gothic for Korean). Yu Gothic is used rather than Hiragino Sans because one face name is
 * written per run, and Office on Windows has Yu Gothic; a Mac falls back to its own Japanese face.
 */
const EAST_ASIAN = /([\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]+|[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]+)/;
const EAST_ASIAN_FACE = (run: string): string => (/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/.test(run) ? 'Malgun Gothic' : 'Yu Gothic');

/**
 * The words of a line as runs, so each run of East Asian letters has its own face and the Latin words keep the design's face. Undefined
 * when the text has no such letters, so the words are written as one run as before. Each line ends with a break.
 */
export function eastAsianRuns(text: string, family: string | undefined): PptxGenJS.TextProps[] | undefined {
  if (!EAST_ASIAN.test(text)) return undefined;
  const runs: PptxGenJS.TextProps[] = [];
  const lines = text.split('\n');
  lines.forEach((line, li) => {
    const parts = line.split(EAST_ASIAN).filter((part) => part.length > 0);
    parts.forEach((part, pi) => {
      const last = pi === parts.length - 1;
      const east = EAST_ASIAN.test(part) && part.match(EAST_ASIAN)?.[0] === part;
      const fontFace = east ? EAST_ASIAN_FACE(part) : family;
      runs.push({ text: part, options: { fontFace, ...(last && li < lines.length - 1 ? { breakLine: true } : {}) } });
    });
    if (parts.length === 0 && li < lines.length - 1) runs.push({ text: '', options: { breakLine: true } });
  });
  return runs;
}

/** The words inside an element, in order. */
function wordsOf(el: DesignElement): string {
  return el.children.map((c) => (isElement(c) ? wordsOf(c) : c.text)).join('');
}

/** A chart's words take the font, size and colours of its first label, so the native chart matches the design's type. */
function writeNativeChart(pptx: PptxGenJS, slide: PptxGenJS.Slide, chart: DesignElement, measured: BoardBoxes['boxes'], design: Design): void {
  const box = measured[chart.id];
  if (!box || !chart.chart) return;
  const labelEl = (function first(el: DesignElement): DesignElement | undefined {
    for (const c of el.children) if (isElement(c)) {
      if (directTextOf(c).length > 0 && measured[c.id]) return c;
      const hit = first(c);
      if (hit) return hit;
    }
    return undefined;
  })(chart);
  const label = labelEl ? measured[labelEl.id] : undefined;
  const ink = label?.colour ? toHex(parseColour(label.colour) ?? [0, 0, 0]).slice(1) : '000000';
  addNativeChart(pptx, slide, chart.chart, { x: box.x / PX_PER_INCH, y: box.y / PX_PER_INCH, w: box.w / PX_PER_INCH, h: box.h / PX_PER_INCH }, design, {
    fontFace: firstFamily(label?.font),
    fontSize: Math.round((label?.size ?? 14) * PT_PER_PX * 10) / 10,
    ink,
    muted: ink,
  });
}

/** Every element inside a table, so the walk does not place its cells a second time. */
function markCells(el: DesignElement, into: Set<string>): void {
  for (const c of el.children) if (isElement(c)) {
    into.add(c.id);
    markCells(c, into);
  }
}

/**
 * Writes a table as a native PowerPoint table: each column keeps its measured width, each row its measured height, text
 * columns read left and figure columns right, and the header is bold with a rule under it.
 */
function writeNativeTable(slide: PptxGenJS.Slide, table: DesignElement, measured: BoardBoxes['boxes'], design: Design, report: PptxReport): void {
  const rowEls = table.children.filter(isElement).flatMap((sec) => sec.children.filter(isElement));
  const cellsOf = (row: DesignElement) => row.children.filter(isElement);
  const firstRow = rowEls[0] ? cellsOf(rowEls[0]) : [];
  const colW = firstRow.map((c) => (measured[c.id]?.w ?? 0) / PX_PER_INCH);
  const boxOf = measured[table.id];
  const rowH = rowEls.map((r) => (measured[r.id]?.h ?? (boxOf?.h ?? 0) / Math.max(1, rowEls.length)) / PX_PER_INCH);
  const rows = rowEls.map((row) =>
    cellsOf(row).map((cell) => {
      const header = cell.tag === 'th';
      // The measured font, size and colour are the ones the browser drew, with the font resolved to its one Office name.
      const box = measured[cell.id];
      const colour = (box?.colour ? parseColour(box.colour) : undefined) ?? resolveColour(cell.style.color, design.tokens) ?? [0, 0, 0];
      const rule = ruleOf(cell, design);
      return {
        text: eastAsianRuns(wordsOf(cell), firstFamily(box?.font ?? cell.style['font-family'])) ?? wordsOf(cell),
        options: {
          bold: header,
          color: toHex(colour).slice(1),
          fontFace: firstFamily(box?.font ?? cell.style['font-family']),
          fontSize: Math.round((box?.size ?? parseFloat(cell.style['font-size'] ?? '16')) * PT_PER_PX * 10) / 10,
          align: (cell.style['text-align'] === 'right' ? 'right' : 'left') as 'left' | 'right',
          valign: 'middle' as const,
          // Each column after the first keeps the design's gap on its left (at least 8 pt), so a figure column does not touch the next one.
          margin: [4, cell.style['text-align'] === 'right' ? 8 : 4, 4, Math.max(8, Math.round((parseFloat(cell.style.padding?.split(/\s+/)[3] ?? '0') || 0) * PT_PER_PX))] as [number, number, number, number],
          border: [
            { type: 'none' as const },
            { type: 'none' as const },
            { type: 'solid' as const, pt: 0.75, color: rule?.colour ?? '000000' },
            { type: 'none' as const },
          ],
        },
      };
    }),
  );
  if (!boxOf || colW.length === 0) return;
  slide.addTable(rows as PptxGenJS.TableRow[], { x: boxOf.x / PX_PER_INCH, y: boxOf.y / PX_PER_INCH, colW, rowH });
  report.shapes += 1;
}

interface PlaceArgs {
  design: Design;
  board: string;
  visit: Visit;
  box: Box;
  page: Page;
  slide: PptxGenJS.Slide;
  pptx: PptxGenJS;
  report: PptxReport;
  assets: Record<string, string>;
}

async function placeElement(a: PlaceArgs): Promise<void> {
  const { visit, box, slide, report, board } = a;
  const el = visit.el;
  const pos = { x: box.x / PX_PER_INCH, y: box.y / PX_PER_INCH, w: box.w / PX_PER_INCH, h: box.h / PX_PER_INCH };
  const fill = solidFill(el, a.design);
  const text = textLinesOf(el);
  const mixed = text.length > 0 && el.children.some((c) => isElement(c) && hasWords(c));

  if (el.tag === 'svg') return pictureOf(a, 'an svg drawing, kept as a picture');
  if (el.style['border-radius'] && fill) return pictureOf(a, 'a rounded shape, kept as a picture', true);
  if (mixed) return pictureOf(a, 'words mixed with other words in one box, kept as a picture');

  if (el.tag === 'img') {
    const src = el.attrs?.src ?? '';
    const id = src.startsWith('asset:') ? src.slice('asset:'.length) : '';
    const url = a.assets[id];
    if (url && /^data:image\//.test(url)) slide.addImage({ data: url, ...pos });
    else report.pictures.push({ board, element: el.id, reason: 'picture is not in the design, so it was left out' });
    return;
  }
  if (fill) {
    slide.addShape(a.pptx.ShapeType.rect, { ...pos, fill: { color: fill }, line: { type: 'none' } });
    report.shapes += 1;
  }
  const rule = ruleOf(el, a.design);
  if (rule) {
    // A border becomes a thin filled rectangle on the edge it sat on, so it stays editable.
    const t = rule.width / PX_PER_INCH;
    const onBottom = rule.edge === 'bottom';
    slide.addShape(a.pptx.ShapeType.rect, {
      x: pos.x,
      y: onBottom ? pos.y + pos.h - t : pos.y,
      w: pos.w,
      h: t,
      fill: { color: rule.colour },
      line: { type: 'none' },
    });
    report.shapes += 1;
  }
  if (text.length > 0) {
    const te = inheritedView(visit);
    const colour = (box.colour ? parseColour(box.colour) : undefined) ?? resolveColour(el.style.color, a.design.tokens) ?? [0, 0, 0];
    const family = firstFamily(box.font);
    const size = box.size ?? 16;
    // The spacing is the element's own line height, not the box height: a box given room for more lines keeps its spacing.
    const lineHeight = lineHeightPx(te.style['line-height'], size) * PT_PER_PX || undefined;
    // A one-line box gets a little room and no wrapping, so a wider fallback font keeps its line instead of breaking it.
    const single = box.lines === 1;
    const grown = single ? growWidth(pos, alignOf(te)) : widenBy(pos, 0.03, alignOf(te));
    const words = te.style['text-transform'] === 'uppercase' ? text.toUpperCase() : text;
    const runs = eastAsianRuns(words, family);
    slide.addText(runs ?? words, {
      ...grown,
      fontFace: family,
      fontSize: Math.round(size * PT_PER_PX * 10) / 10,
      color: toHex(colour).slice(1),
      bold: isBold(te),
      align: alignOf(te),
      valign: 'top',
      margin: 0,
      wrap: !single,
      charSpacing: letterSpacingPt(te, size),
      ...(lineHeight ? { lineSpacing: Math.round(lineHeight * 10) / 10 } : {}),
    });
    report.textBoxes += 1;
  }
}

/** Text properties that are inherited: the nearest ancestor that sets one, as the browser would apply it. */
const INHERITED = ['text-align', 'font-weight', 'letter-spacing', 'text-transform'] as const;

function inheritedView(visit: Visit): DesignElement {
  const style: Record<string, string> = { ...visit.el.style };
  for (const key of INHERITED) {
    if (style[key] !== undefined) continue;
    for (let i = visit.ancestors.length - 1; i >= 0; i -= 1) {
      const value = visit.ancestors[i]!.style[key];
      if (value !== undefined) {
        style[key] = value;
        break;
      }
    }
  }
  return { ...visit.el, style };
}

/** Widens a box by a share of its width, keeping its alignment edge where it was: spare room for the other engine's letter widths. */
function widenBy(pos: { x: number; y: number; w: number; h: number }, share: number, align: string | undefined): typeof pos {
  const extra = pos.w * share;
  if (align === 'right') return { ...pos, x: pos.x - extra, w: pos.w + extra };
  if (align === 'center') return { ...pos, x: pos.x - extra / 2, w: pos.w + extra };
  return { ...pos, w: pos.w + extra };
}

/** Widens a one-line box by 8%, keeping its alignment edge where it was. */
function growWidth(pos: { x: number; y: number; w: number; h: number }, align: string | undefined): typeof pos {
  const extra = pos.w * 0.08;
  if (align === 'right') return { ...pos, x: pos.x - extra, w: pos.w + extra };
  if (align === 'center') return { ...pos, x: pos.x - extra / 2, w: pos.w + extra };
  return { ...pos, w: pos.w + extra };
}

/**
 * A picture of one element. Words inside it are hidden for the shot when they are drawn as live text boxes of their own,
 * so the words are not printed twice, once in the picture and once on top of it.
 */
async function pictureOf(a: PlaceArgs, reason: string, hideWords = false): Promise<void> {
  const cid = a.visit.el.id;
  const target = a.page.locator(`[data-cid="${cid}"]`);
  if (hideWords) {
    await a.page.evaluate((id) => {
      const root = document.querySelector(`[data-cid="${id}"]`);
      root?.querySelectorAll<HTMLElement>('*').forEach((n) => {
        if ([...n.childNodes].some((c) => c.nodeType === 3 && (c.textContent ?? '').trim())) n.style.visibility = 'hidden';
      });
    }, cid);
  }
  const png = await takePicture(target, { type: 'png' });
  if (hideWords) await a.page.evaluate((id) => document.querySelectorAll<HTMLElement>(`[data-cid="${id}"] *`).forEach((n) => (n.style.visibility = '')), cid);
  const b = a.box;
  a.slide.addImage({ data: `data:image/png;base64,${Buffer.from(png).toString('base64')}`, x: b.x / PX_PER_INCH, y: b.y / PX_PER_INCH, w: b.w / PX_PER_INCH, h: b.h / PX_PER_INCH });
  a.report.pictures.push({ board: a.board, element: a.visit.el.id, reason });
}

function hasWords(el: DesignElement): boolean {
  return directTextOf(el).length > 0 || el.children.some((c) => isElement(c) && hasWords(c));
}

function solidFill(el: DesignElement, design: Design): string | undefined {
  const value = el.style['background-color'] ?? el.style.background;
  if (!value || /^(transparent|none|inherit)$/i.test(value.trim())) return undefined;
  const rgb = resolveColour(value, design.tokens);
  return rgb ? toHex(rgb).slice(1) : undefined;
}

function firstFamily(font: string | undefined): string {
  if (!font || font === 'system fallback') return 'Arial';
  return (font.split(',')[0] ?? 'Arial').trim().replace(/^['"]|['"]$/g, '') || 'Arial';
}

/** A solid bottom or top border in px, read from the element's own style. */
function ruleOf(el: DesignElement, design: Design): { edge: 'top' | 'bottom'; width: number; colour: string } | undefined {
  for (const edge of ['bottom', 'top'] as const) {
    const value = el.style[`border-${edge}`];
    if (!value) continue;
    const m = /^(\d+(?:\.\d+)?)px\s+solid\s+(.+)$/.exec(value.trim());
    if (!m) continue;
    const rgb = resolveColour(m[2]!.trim(), design.tokens);
    if (!rgb) continue;
    return { edge, width: Math.max(1, Number(m[1])), colour: toHex(rgb).slice(1) };
  }
  return undefined;
}

/** A line height in px: a unitless multiple of the size, or px. Zero when the design sets none. */
function lineHeightPx(value: string | undefined, size: number): number {
  if (!value || value === 'normal') return 0;
  const m = /^(\d+(?:\.\d+)?)(px)?$/.exec(value.trim());
  if (!m) return 0;
  return m[2] ? Number(m[1]) : Number(m[1]) * size;
}

/** Letter spacing in pt, when the design sets it in px or em. */
function letterSpacingPt(el: DesignElement, size: number): number | undefined {
  const v = el.style['letter-spacing'];
  if (!v) return undefined;
  const m = /^(-?\d+(?:\.\d+)?)(px|em)$/.exec(v.trim());
  if (!m) return undefined;
  const px = m[2] === 'em' ? Number(m[1]) * size : Number(m[1]);
  const pt = Math.round(px * PT_PER_PX * 10) / 10;
  return pt === 0 ? undefined : pt;
}

function isBold(el: DesignElement): boolean {
  const w = el.style['font-weight'];
  return w === 'bold' || Number(w) >= 600;
}

function alignOf(el: DesignElement): 'left' | 'center' | 'right' {
  const a = el.style['text-align'];
  return a === 'center' || a === 'right' ? a : 'left';
}
