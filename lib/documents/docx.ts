/**
 * Writes a report with the docx library: real heading styles, a header and a page-number footer, tables with a
 * repeated header row, pictures at their true shape. A chart becomes its data table with a caption, because the
 * library has no native Word chart; the report says so.
 */
import {
  AlignmentType,
  LeaderType,
  Tab,
  TabStopType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  PageNumber,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { Block, DocumentModel } from './model';
import { themeFor, type Theme } from './themes';
import { fitInside, type PictureInfo } from './image';

export const hex = (c: string): string => c.replace('#', '');
const TWIPS_PER_INCH = 1440;
/** A4 width in inches, and the text width between the theme's margins. Nothing is drawn wider than this. */
const PAGE_WIDTH_IN = 11906 / TWIPS_PER_INCH;
export const textWidthIn = (theme: Theme): number => PAGE_WIDTH_IN - 2 * theme.margin;

export function para(text: string, theme: Theme, opts: { size?: number; bold?: boolean; italic?: boolean; color?: string; keepNext?: boolean; before?: number; after?: number } = {}): Paragraph {
  return new Paragraph({
    ...(opts.keepNext ? { keepNext: true } : {}),
    spacing: { before: opts.before ?? 0, after: opts.after ?? 140 },
    children: [new TextRun({ text, font: theme.fonts.body, size: (opts.size ?? theme.scale.body) * 2, bold: opts.bold, italics: opts.italic, color: hex(opts.color ?? theme.colors.ink) })],
  });
}

/** Figures read right-aligned: units, signs, separators and percentages count as figures. */
export const isFigure = (text: string): boolean => /^[-+(]?[$€£]?\d[\d,. ]*%?\)?$/.test(text.trim());

function table(block: Extract<Block, { type: 'table' }>, theme: Theme): Table {
  // A column of figures reads right, and its header sits over the figures.
  const figureColumn = (i: number) => block.rows.length > 0 && block.rows.every((r) => isFigure(String(r[i] ?? '')));
  // Cells keep their words off the rules: side padding, and more on the right of a figure column so figures do not touch the next column.
  // Each column is as wide as its longest entry, within limits, so a short column does not break its words.
  // Headers are bold, so they count at 1.4 characters each; no column is narrower than 12.
  const weights = block.header.map((h, i) => Math.min(40, Math.max(12, Math.ceil(String(h).length * 1.4), ...block.rows.map((r) => String(r[i] ?? '').length))));
  const total = weights.reduce((a, b) => a + b, 0);
  const pct = weights.map((w) => Math.floor((w / total) * 100));
  pct[0] = (pct[0] ?? 0) + (100 - pct.reduce((a, b) => a + b, 0));
  const cell = (text: string, header: boolean, column: number, last: boolean) =>
    new TableCell({
      width: { size: pct[column] ?? Math.floor(100 / block.header.length), type: WidthType.PERCENTAGE },
      shading: header ? { type: ShadingType.CLEAR, color: 'auto', fill: hex(theme.colors.accent) } : undefined,
      margins: { top: 80, bottom: 80, left: 140, right: figureColumn(column) ? 220 : 140 },
      children: [
        new Paragraph({
          ...(last ? {} : { keepNext: true }),
          alignment: (header ? figureColumn(column) : isFigure(text)) ? AlignmentType.RIGHT : AlignmentType.LEFT,
          children: [new TextRun({ text, font: theme.fonts.body, size: (theme.scale.body - 2) * 2, bold: header, color: hex(header ? theme.colors.onAccent : theme.colors.ink) })],
        }),
      ],
    });
  const rule = { style: BorderStyle.SINGLE, size: 4, color: hex(theme.colors.rule) };
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { top: rule, bottom: rule, left: none, right: none, insideHorizontal: rule, insideVertical: none },
    rows: [
      new TableRow({ tableHeader: true, cantSplit: true, children: block.header.map((h, i) => cell(h, true, i, false)) }),
      ...block.rows.map((row, r) => new TableRow({ cantSplit: true, children: row.map((c, i) => cell(String(c), false, i, r === block.rows.length - 1)) })),
    ],
  });
}

export function blockParagraphs(block: Block, theme: Theme, pictures: Map<string, PictureInfo>, next?: Block): (Paragraph | Table)[] {
  // A line that introduces a list, a table, a figure or a quote stays on the page with what follows it.
  const introduces = next !== undefined && next.type !== 'text' && next.type !== 'heading';
  switch (block.type) {
    case 'heading': {
      const level = block.level ?? 2;
      return [new Paragraph({ heading: level === 1 ? HeadingLevel.HEADING_1 : level === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_2, children: [new TextRun({ text: block.text })] })];
    }
    case 'text':
      return [para(block.text, theme, { keepNext: introduces, after: introduces ? 100 : 140 })];
    case 'quote':
      // Room above and below, the quote with its speaker on the next line, and both kept together.
      return [new Paragraph({ keepNext: true, indent: { left: 720 }, spacing: { before: 280, after: 80 }, children: [new TextRun({ text: `\u201C${block.text}\u201D`, italics: true, font: theme.fonts.heading, size: (theme.scale.heading) * 2, color: hex(theme.colors.accent) })] }),
        ...(block.by ? [new Paragraph({ indent: { left: 720 }, spacing: { after: 240 }, children: [new TextRun({ text: `\u2014 ${block.by}`, font: theme.fonts.body, size: theme.scale.caption * 2, color: hex(theme.colors.muted) })] })] : [])];
    case 'bullets':
      // Items stay together, and the list keeps with what follows; the last item closes the run.
      return block.items.map((t, i) => new Paragraph({ bullet: { level: 0 }, ...(i < block.items.length - 1 ? { keepNext: true } : {}), spacing: { before: i === 0 ? 60 : 0, after: 80 }, children: [new TextRun({ text: t, font: theme.fonts.body, size: theme.scale.body * 2 })] }));
    case 'stat':
      return [
        new Paragraph({ spacing: { after: 40 }, children: [new TextRun({ text: block.value, bold: true, font: theme.fonts.heading, size: theme.scale.heading * 2, color: hex(theme.colors.accent) })] }),
        para(block.label, theme, { color: theme.colors.muted }),
      ];
    case 'table':
      return [...(block.caption ? [para(block.caption, theme, { size: theme.scale.caption, italic: true, color: theme.colors.muted, keepNext: true, after: 80 })] : []), table(block, theme), new Paragraph({ children: [], spacing: { after: 160 } })];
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
      const width = Math.min(6.2, block.width ?? 5, textWidthIn(theme));
      const fit = fitInside(pic.width, pic.height, width, 6.5);
      return [
        new Paragraph({
          children: [new ImageRun({ type: pic.type, data: pic.data, transformation: { width: Math.round(fit.w * 96), height: Math.round(fit.h * 96) }, altText: { name: block.alt, description: block.alt, title: block.alt } })],
        }),
      ];
    }
  }
}

/** A report can have a contents list only with three headings. Whether it has one depends on the drawn pages (index.ts). */
export const wantsContents = (doc: DocumentModel): boolean => !doc.form && (doc.pages ?? []).filter((p) => p.title).length >= 3;

export async function writeReport(doc: DocumentModel, pictures: Map<string, PictureInfo>, contentsPages?: (number | undefined)[]): Promise<Buffer> {
  const theme = themeFor(doc.theme);
  const margin = Math.round(theme.margin * TWIPS_PER_INCH);
  const pages = doc.pages ?? [];
  const children: (Paragraph | Table)[] = [];
  const headings = pages.filter((p) => p.title).map((p) => p.title as string);

  children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: doc.title })] }));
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
  pages.forEach((page, i) => {
    // Each page starts on a new sheet through the heading, not through an empty paragraph with a break in it.
    // The first section follows the contents on the same page; each later page starts a new one.
    // A page starts a new sheet only when it asks for one; otherwise the section runs on from the one before.
    const newPage = page.newPage === true && i > 0;
    if (page.title) children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, ...(newPage ? { pageBreakBefore: true } : {}), children: [new TextRun({ text: page.title })] }));
    else if (newPage) children.push(new Paragraph({ pageBreakBefore: true, children: [] }));
    page.blocks.forEach((block, b) => children.push(...blockParagraphs(block, theme, pictures, page.blocks[b + 1])));
  });

  const document = new Document({
    creator: doc.author ?? 'Codoptic',
    title: doc.title,
    styles: {
      default: { document: { run: { font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) } } },
      paragraphStyles: [
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: theme.fonts.heading, size: theme.scale.title * 2, bold: true, color: hex(theme.colors.ink) }, paragraph: { spacing: { before: 240, after: 160 }, keepNext: true } },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: theme.fonts.heading, size: theme.scale.heading * 2, bold: true, color: hex(theme.colors.accent) }, paragraph: { spacing: { before: 200, after: 120 }, keepNext: true } },
        { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: theme.fonts.heading, size: theme.scale.body * 2, bold: true, color: hex(theme.colors.ink) }, paragraph: { spacing: { before: 160, after: 80 }, keepNext: true } },
        { id: 'Title', name: 'Title', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: theme.fonts.heading, size: theme.scale.display * 2, bold: true, color: hex(theme.colors.ink) }, paragraph: { spacing: { after: 240 } } },
      ],
    },
    sections: [
      {
        properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: margin, bottom: margin, left: margin, right: margin } } },
        headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: doc.title, size: theme.scale.caption * 2, color: hex(theme.colors.muted), font: theme.fonts.body })] })] }) },
        footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT], size: theme.scale.caption * 2, color: hex(theme.colors.muted), font: theme.fonts.body })] })] }) },
        children,
      },
    ],
  });
  return Buffer.from(await Packer.toBuffer(document));
}
