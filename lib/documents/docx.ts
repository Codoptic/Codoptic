/**
 * Writes a report with the docx library: real heading styles, a header and a page-number footer, tables with a
 * repeated header row, pictures at their true shape. A chart becomes its data table with a caption, because the
 * library has no native Word chart; the report says so.
 */
import {
  AlignmentType,
  BorderStyle,
  LeaderType,
  Tab,
  TabStopType,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ExternalHyperlink,
  LevelFormat,
  ImageRun,
  PageOrientation,
  PageNumber,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { Align, Block, DocumentModel, Page, Run } from './model';
import { themeFor, type Theme } from './themes';
import { fitInside, type PictureInfo } from './image';
import { wordTable, isFigure, shareTwips } from './wordTable';
import { wordTheme } from './wordType';

export { isFigure };

export const hex = (c: string): string => c.replace('#', '');
const TWIPS_PER_INCH = 1440;
/** A4 width in inches, and the text width between the theme's margins. Nothing is drawn wider than this. */
const PAGE_WIDTH_IN = 11906 / TWIPS_PER_INCH;
export const textWidthIn = (theme: Theme): number => (theme.paper ? theme.paper.width / TWIPS_PER_INCH : PAGE_WIDTH_IN) - 2 * theme.margin;

/** The same theme on a landscape page: A4 turned on its side. Its text width is the page's, so pictures and tables are scaled to it. */
export const landscapeOf = (theme: Theme): Theme => ({ ...theme, paper: { width: 16838, height: 11906 } });

export function para(text: string, theme: Theme, opts: { size?: number; bold?: boolean; italic?: boolean; color?: string; keepNext?: boolean; before?: number; after?: number; align?: Align; fill?: string } = {}): Paragraph {
  return new Paragraph({
    ...(opts.fill ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: opts.fill.replace('#', '') } } : {}),
    ...(opts.keepNext ? { keepNext: true } : {}),
    ...(opts.align ? { alignment: alignmentOf(opts.align) } : {}),
    spacing: { before: opts.before ?? 0, after: opts.after ?? 140 },
    children: [new TextRun({ text, font: theme.fonts.body, size: (opts.size ?? theme.scale.body) * 2, bold: opts.bold, italics: opts.italic, color: hex(opts.color ?? theme.colors.ink) })],
  });
}


/** Parts side by side: one row of a table with no lines, each part's own paragraphs in its cell. */
function columnsTable(block: Extract<Block, { type: 'columns' }>, theme: Theme, pictures: Map<string, PictureInfo>, width?: number): Table {
  // A row inside a cell of another row takes that cell's width, not the page's.
  const total = width ?? Math.round(textWidthIn(theme) * TWIPS_PER_INCH);
  const grid = block.rows?.length ? block.rows : [block.cells];
  const columns = grid[0]!.length;
  const shares = block.shares?.length === columns && block.shares.every((s) => s > 0) ? block.shares : grid[0]!.map(() => 1);
  const widths = shareTwips(shares, total);
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const rule = block.rule ? { style: BorderStyle.SINGLE, size: 4, color: hex(block.rule) } : none;
  // The design's gap after each part (CSS pixels, 15 twips to the pixel); a part without one keeps the usual 200 twips.
  const gap = block.gap !== undefined ? Math.max(0, Math.round(block.gap * 15)) : 200;
  const pad = block.rowPad !== undefined ? Math.max(0, Math.round(block.rowPad * 15)) : 0;
  return new Table({
    width: { size: total, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: widths,
    borders: { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none },
    rows: grid.map((cells) => new TableRow({
      cantSplit: true,
      children: cells.map((cell, i) => {
        const paragraphs = cell.flatMap((b, k) => blockParagraphs(b, theme, pictures, cell[k + 1], widths[i]! - gap));
        // A table cell ends in a paragraph, so an empty part still has one.
        const content = paragraphs.length && paragraphs[paragraphs.length - 1] instanceof Paragraph ? paragraphs : [...paragraphs, new Paragraph({ children: [] })];
        // A band's words keep a little room inside its shading.
        const margins = block.fill ? { left: 200, right: 200, top: 120, bottom: 120 } : { left: 0, right: gap, top: pad, bottom: pad };
        return new TableCell({ width: { size: widths[i]!, type: WidthType.DXA }, margins, ...(block.fill ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: block.fill.replace('#', '') } } : {}), ...(block.rule ? { borders: { top: none, bottom: rule, left: none, right: none } } : {}), children: content });
      }),
    })),
  });
}

export function blockParagraphs(block: Block, theme: Theme, pictures: Map<string, PictureInfo>, next?: Block, width?: number): (Paragraph | Table)[] {
  // A line that introduces a list, a table, a figure or a quote stays on the page with what follows it.
  const introduces = next !== undefined && next.type !== 'text' && next.type !== 'heading';
  switch (block.type) {
    case 'heading': {
      const level = block.level ?? 2;
      // A heading inside a cell of a row starts at the top of the cell, with no space above it.
      return [new Paragraph({ heading: level === 1 ? HeadingLevel.HEADING_1 : level === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_2, ...(width !== undefined ? { spacing: { before: 0, after: 60 } } : {}), ...(block.align ? { alignment: alignmentOf(block.align) } : {}), children: [new TextRun({ text: block.text, ...(block.size ? { size: Math.round(block.size * 2) } : {}), ...(block.color ? { color: hex(block.color) } : {}), ...(block.bold === false ? { bold: false } : {}) })] })];
    }
    case 'text':
      // Links, bold, slant and code stay as Word text, in the order they were written.
      if (block.runs?.length) {
        return [new Paragraph({ ...(introduces ? { keepNext: true } : {}), ...(block.fill ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: block.fill.replace('#', '') } } : {}), ...(block.align ? { alignment: alignmentOf(block.align) } : {}), spacing: { before: 0, after: introduces ? 100 : 140 }, children: runParts(block.runs, theme, (block.size ?? theme.scale.body) * 2, block.color ?? theme.colors.ink, block.bold, block.fill !== undefined || block.runs.some((r) => r.fill !== undefined)) })];
      }
      return [para(block.text, theme, { keepNext: introduces, after: introduces ? 100 : 140, ...(block.color ? { color: block.color } : {}), ...(block.bold ? { bold: true } : {}), ...(block.align ? { align: block.align } : {}), ...(block.fill ? { fill: block.fill } : {}), ...(block.size ? { size: block.size } : {}) })];
    case 'quote':
      // Room above and below, the quote with its speaker on the next line, and both kept together.
      return [new Paragraph({ keepNext: true, indent: { left: 720 }, spacing: { before: 280, after: 80 }, children: [new TextRun({ text: `\u201C${block.text}\u201D`, italics: true, font: theme.fonts.heading, size: (theme.scale.heading) * 2, color: hex(theme.colors.accent) })] }),
        ...(block.by ? [new Paragraph({ indent: { left: 720 }, spacing: { after: 240 }, children: [new TextRun({ text: `\u2014 ${block.by}`, font: theme.fonts.body, size: theme.scale.caption * 2, color: hex(theme.colors.muted) })] })] : [])];
    case 'bullets':
      // A list with Word's own numbering: each item takes its kind from its own list, and a new instance starts at 1.
      if (block.native) {
        return block.items.map((t, i) => new Paragraph({
          numbering: { reference: block.native!.orderedItems[i] ? ORDERED_LIST : BULLET_LIST, level: Math.min(8, Math.max(0, block.levels?.[i] ?? 0)), instance: block.native!.instance },
          ...(i < block.items.length - 1 ? { keepNext: true } : {}),
          spacing: { before: i === 0 ? 60 : 0, after: 80 },
          children: [new TextRun({ text: t, font: theme.fonts.body, size: theme.scale.body * 2, color: hex(block.color ?? theme.colors.ink) })],
        }));
      }
      // Numbered and nested lists are written with their numbers and indents; a plain list is unchanged.
      if (block.ordered || block.levels) {
        return block.items.map((t, i) => {
          const level = Math.min(8, Math.max(0, block.levels?.[i] ?? 0));
          const number = block.ordered ? `${i + 1}. ` : '\u2022 ';
          return new Paragraph({
            ...(i < block.items.length - 1 ? { keepNext: true } : {}),
            indent: { left: 360 + level * 360, hanging: 360 },
            spacing: { before: i === 0 ? 60 : 0, after: 80 },
            children: [new TextRun({ text: `${number}${t}`, font: theme.fonts.body, size: theme.scale.body * 2, color: hex(block.color ?? theme.colors.ink) })],
          });
        });
      }
      // Items stay together, and the list keeps with what follows; the last item closes the run.
      return block.items.map((t, i) => new Paragraph({ bullet: { level: 0 }, ...(i < block.items.length - 1 ? { keepNext: true } : {}), spacing: { before: i === 0 ? 60 : 0, after: 80 }, children: [new TextRun({ text: t, font: theme.fonts.body, size: theme.scale.body * 2, ...(block.color ? { color: hex(block.color) } : {}) })] }));
    case 'stat':
      return [
        new Paragraph({ spacing: { after: 40 }, children: [new TextRun({ text: block.value, bold: true, font: theme.fonts.heading, size: theme.scale.heading * 2, color: hex(theme.colors.accent) })] }),
        para(block.label, theme, { color: theme.colors.muted }),
      ];
    case 'columns':
      return [columnsTable(block, theme, pictures, width), new Paragraph({ children: [], spacing: { after: 120 } })];
    case 'table':
      // Room above the table as well as below it: a small spacer, then the table, then the gap after.
      return [...(block.caption ? [para(block.caption, theme, { size: theme.scale.caption, italic: true, color: theme.colors.muted, keepNext: true, before: 160, after: 80 })] : [new Paragraph({ keepNext: true, spacing: { before: 0, after: 120 }, children: [new TextRun({ text: '', size: 8 })] })]), wordTable(block, theme, Math.round(textWidthIn(theme) * TWIPS_PER_INCH)), new Paragraph({ children: [], spacing: { after: 200 } })];
    case 'chart': {
      // Word has no native chart here: the chart is drawn in the theme as a picture, with a caption and alt text.
      const picture = pictures.get(`chart:${block.title ?? ''}:${block.categories.join('|')}`);
      if (!picture) return [];
      const fit = fitInside(picture.width, picture.height, Math.min(6.2, textWidthIn(theme)), 4.6);
      return [
        new Paragraph({
          keepNext: true,
          spacing: { before: 120, after: 60 },
          children: [new ImageRun({ type: 'png', data: picture.data, transformation: { width: Math.round(fit.w * 96), height: Math.round(fit.h * 96) }, altText: { name: block.title ?? 'Chart', description: `Chart: ${block.categories.join(', ')}`, title: block.title ?? 'Chart' } })],
        }),
        para(block.title ? `Figure: ${block.title}` : 'Figure', theme, { size: theme.scale.caption, italic: true, color: theme.colors.muted }),
      ];
    }
    case 'image': {
      const pic = pictures.get(block.path);
      if (!pic) return [];
      // A picture with a share takes that part of the text width, never more than its own size (width) or the text width.
      const width = block.share !== undefined ? Math.min(block.share * textWidthIn(theme), block.width ?? Infinity, textWidthIn(theme)) : Math.min(6.2, block.width ?? 5, textWidthIn(theme));
      const fit = fitInside(pic.width, pic.height, width, 6.5);
      return [
        new Paragraph({
          children: [new ImageRun({ type: pic.type, data: pic.data, transformation: { width: Math.round(fit.w * 96), height: Math.round(fit.h * 96) }, altText: { name: block.alt, description: block.alt, title: block.alt } })],
        }),
      ];
    }
  }
}

const alignmentOf = (align: Align): (typeof AlignmentType)[keyof typeof AlignmentType] => (align === 'center' ? AlignmentType.CENTER : align === 'right' ? AlignmentType.RIGHT : AlignmentType.LEFT);

/** The runs of one paragraph as Word text. A link is a real link for a web, mail or phone address; any other address is plain text. */
// A link takes the accent colour, except on a band or button, where it keeps the words' own ink (the accent could not be read there).
export function runParts(runs: Run[], theme: Theme, size: number, color: string, bold?: boolean, onFill = false): (TextRun | ExternalHyperlink)[] {
  return runs.map((run, i) => {
    // A shaded word (a button) has a space each side inside its shading, as the drawn button does.
    const pad = run.fill !== undefined;
    const words = pad ? `${i === 0 ? '\u00a0' : ''}${run.text}${i === runs.length - 1 ? '\u00a0' : ''}` : run.text;
    const look = { text: words, font: run.code ? theme.fonts.mono : theme.fonts.body, size, bold: run.bold || bold, italics: run.italic, color: hex(run.href && !onFill ? theme.colors.accent : color), ...(run.fill ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: run.fill.replace('#', '') } } : {}), ...(run.outline ? { border: { style: BorderStyle.SINGLE, size: 6, color: hex(run.outline), space: 1 } } : {}) };
    if (run.href && /^(https?:\/\/|mailto:|tel:)/i.test(run.href)) {
      return new ExternalHyperlink({ link: run.href, children: [new TextRun({ ...look, underline: {} })] });
    }
    return new TextRun(look);
  });
}

/** Whether a list with Word's own numbering is written anywhere in the blocks, including inside a grid or a band. */
function hasNativeList(blocks: Block[]): boolean {
  return blocks.some((b) => (b.type === 'bullets' && b.native !== undefined) || (b.type === 'columns' && [...b.cells, ...(b.rows ?? []).flat()].some((cell) => hasNativeList(cell))));
}

/** A report can have a contents list only with three headings. Whether it has one depends on the drawn pages (index.ts). */
export const wantsContents = (doc: DocumentModel): boolean => !doc.form && (doc.pages ?? []).filter((p) => p.title).length >= 3;

/**
 * A design's own footer: its words at the left, and its page number at the right edge as Word's page fields (so "Page 1 of 1"
 * counts the real pages). Its top rule is the design's, when it draws one.
 */
export function designFooter(footer: NonNullable<DocumentModel['footer']>, theme: Theme): Footer {
  const style = { size: theme.scale.caption * 2, color: hex(theme.colors.muted), font: theme.fonts.body };
  const number = footer.page === 'slash' ? [PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES] : ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES];
  return new Footer({ children: [new Paragraph({
    tabStops: [{ type: TabStopType.RIGHT, position: Math.round(textWidthIn(theme) * TWIPS_PER_INCH) }],
    ...(footer.rule ? { border: { top: { style: BorderStyle.SINGLE, size: 6, color: hex(footer.rule), space: 6 } } } : {}),
    children: [
      new TextRun({ text: footer.left, ...style }),
      new TextRun({ children: [new Tab(), ...number], ...style }),
    ],
  })] });
}

/** The page number, centred, in the footer. Every page of every recipe has it here and nowhere else. */
export function pageFooter(theme: Theme): Footer {
  return new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT], size: theme.scale.caption * 2, color: hex(theme.colors.muted), font: theme.fonts.body })] })] });
}

/** Word's own list definitions: a numbered list (1., a., i.) and a bulleted list, nine levels each. Used by lists with `native`. */
export const ORDERED_LIST = 'ordered-list';
export const BULLET_LIST = 'bullet-list';
const LETTERS = [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN];
const BULLETS = ['\u2022', '\u25E6', '\u25AA'];
const LIST_INDENT = 360;
const NATIVE_NUMBERING = {
  config: [
    {
      reference: ORDERED_LIST,
      levels: Array.from({ length: 9 }, (_, level) => ({ level, format: LETTERS[level % 3]!, text: `%${level + 1}.`, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: LIST_INDENT * (level + 1), hanging: LIST_INDENT } } } })),
    },
    {
      reference: BULLET_LIST,
      levels: Array.from({ length: 9 }, (_, level) => ({ level, format: LevelFormat.BULLET, text: BULLETS[level % 3]!, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: LIST_INDENT * (level + 1), hanging: LIST_INDENT } } } })),
    },
  ],
};

export async function writeReport(doc: DocumentModel, pictures: Map<string, PictureInfo>, contentsPages?: (number | undefined)[]): Promise<Buffer> {
  const theme = wordTheme(doc.customTheme ?? themeFor(doc.theme));
  const pages = doc.pages ?? [];
  const children: (Paragraph | Table)[] = [];
  const headings = pages.filter((p) => p.title).map((p) => p.title as string);

  // A caller with its own headings can leave the title line out; the file's title property is always kept.
  if (doc.titleLine !== false) children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: doc.title })] }));
  // A quiet line under the title: the owner of a plan, or the audience of a report.
  if (doc.subtitle) children.push(para(doc.subtitle, theme, { size: theme.scale.body, color: theme.colors.muted, after: 240 }));
  // The contents list comes only when the caller has the drawn page numbers (contentsPages), so it is decided by the render.
  const withContents = contentsPages !== undefined && headings.length >= 3;
  if (withContents) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: 'Contents' })] }));
    // Each entry: its number, a dotted leader, and the page it starts on, read from the drawn pages when they are known.
    headings.forEach((h, i) => {
      const page = contentsPages?.[i];
      children.push(new Paragraph({
        tabStops: [{ type: TabStopType.RIGHT, position: Math.round(textWidthIn(theme) * TWIPS_PER_INCH), leader: LeaderType.DOT }],
        spacing: { after: 80 },
        children: [
          new TextRun({ text: `${i + 1}. ${h}`, font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) }),
          new TextRun({ children: [new Tab(), ...(page !== undefined ? [String(page)] : [])], font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) }),
        ],
      }));
    });
  }
  // A run of pages on one orientation is one section. A mixed file (landscape and portrait pages) starts a section for each board.
  const mixed = pages.some((p) => p.landscape) && pages.some((p) => !p.landscape);
  const runs: { landscape: boolean; pages: Page[]; first: number }[] = [];
  pages.forEach((page, i) => {
    const last = runs[runs.length - 1];
    if (!last || last.landscape !== (page.landscape === true) || (mixed && page.newPage)) runs.push({ landscape: page.landscape === true, pages: [page], first: i });
    else last.pages.push(page);
  });
  const margin = Math.round(theme.margin * TWIPS_PER_INCH);
  const sectionList = runs.map((run, r) => {
    // A landscape section is written with its own text width, so its pictures and tables are scaled to that page.
    const sectionTheme = run.landscape ? landscapeOf(theme) : theme;
    const out: (Paragraph | Table)[] = r === 0 ? children : [];
    run.pages.forEach((page, k) => {
      // Each page starts on a new sheet through the heading, not through an empty paragraph with a break in it.
      // The first page of a section already starts a sheet; a page inside a section starts one only when it asks for one.
      const newPage = page.newPage === true && k > 0;
      if (page.title) out.push(new Paragraph({ heading: HeadingLevel.HEADING_1, ...(newPage ? { pageBreakBefore: true } : {}), children: [new TextRun({ text: page.title })] }));
      else if (newPage) out.push(new Paragraph({ pageBreakBefore: true, children: [] }));
      page.blocks.forEach((block, b) => out.push(...blockParagraphs(block, sectionTheme, pictures, page.blocks[b + 1])));
    });
    const footers = doc.footer ? designFooter(doc.footer, sectionTheme) : pageFooter(sectionTheme);
    const pageSize = run.landscape ? { width: 11906, height: 16838, orientation: PageOrientation.LANDSCAPE } : { width: 11906, height: 16838 };
    return {
      properties: { ...(r === 0 ? { titlePage: true } : {}), page: { size: pageSize, margin: { top: margin, bottom: margin, left: margin, right: margin } } },
      // Page 1 carries the title already, so its header is left empty. The page number sits in the footer on every page.
      headers: {
        default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: doc.pageHeader === false ? [] : [new TextRun({ text: doc.title, size: theme.scale.caption * 2, color: hex(theme.colors.muted), font: theme.fonts.body })] })] }),
        ...(r === 0 ? { first: new Header({ children: [new Paragraph({ children: [] })] }) } : {}),
      },
      // A design's own footer (with its page number as a field) replaces the centred number; otherwise the number is centred.
      footers: r === 0 && doc.footer ? { default: designFooter(doc.footer, sectionTheme), first: designFooter(doc.footer, sectionTheme) } : { default: footers, ...(r === 0 ? { first: footers } : {}) },
      children: out,
    };
  });

  const document = new Document({
    creator: doc.author ?? 'Codoptic',
    title: doc.title,
    // A design's own page colour is the page colour, so light text on a dark design stays readable in Word.
    ...(doc.customTheme ? { background: { color: hex(theme.colors.page) } } : {}),
    ...(pages.some((p) => hasNativeList(p.blocks)) ? { numbering: NATIVE_NUMBERING } : {}),
    styles: {
      default: { document: { run: { font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) } } },
      paragraphStyles: [
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: theme.fonts.heading, size: (doc.headingSizes?.[1] ?? theme.scale.heading) * 2, bold: true, color: hex(theme.colors.heading ?? theme.colors.ink) }, paragraph: { spacing: { before: 360, after: 120 }, keepNext: true } },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: theme.fonts.heading, size: (doc.headingSizes?.[2] ?? theme.scale.sub ?? theme.scale.heading) * 2, bold: true, color: hex(theme.colors.accent) }, paragraph: { spacing: { before: 260, after: 100 }, keepNext: true } },
        { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: theme.fonts.heading, size: (doc.headingSizes?.[3] ?? theme.scale.body) * 2, bold: true, color: hex(theme.colors.ink) }, paragraph: { spacing: { before: 160, after: 80 }, keepNext: true } },
        { id: 'Title', name: 'Title', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: theme.fonts.heading, size: theme.scale.display * 2, bold: true, color: hex(theme.colors.ink) }, paragraph: { spacing: { after: 240 } } },
      ],
    },
    sections: sectionList,
  });
  return Buffer.from(await Packer.toBuffer(document));
}
