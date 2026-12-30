/**
 * Writes a report with the docx library: real heading styles, a header and a page-number footer, tables with a
 * repeated header row, pictures at their true shape. A chart becomes its data table with a caption, because the
 * library has no native Word chart; the report says so.
 */
import {
  AlignmentType,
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

const hex = (c: string): string => c.replace('#', '');
const TWIPS_PER_INCH = 1440;

function para(text: string, theme: Theme, opts: { size?: number; bold?: boolean; italic?: boolean; color?: string } = {}): Paragraph {
  return new Paragraph({
    spacing: { after: 140 },
    children: [new TextRun({ text, font: theme.fonts.body, size: (opts.size ?? theme.scale.body) * 2, bold: opts.bold, italics: opts.italic, color: hex(opts.color ?? theme.colors.ink) })],
  });
}

function table(block: Extract<Block, { type: 'table' }>, theme: Theme): Table {
  const cell = (text: string, header: boolean) =>
    new TableCell({
      shading: header ? { type: ShadingType.CLEAR, color: 'auto', fill: hex(theme.colors.accent) } : undefined,
      margins: { top: 60, bottom: 60, left: 100, right: 100 },
      children: [
        new Paragraph({
          children: [new TextRun({ text, font: theme.fonts.body, size: (theme.scale.body - 2) * 2, bold: header, color: hex(header ? theme.colors.onAccent : theme.colors.ink) })],
        }),
      ],
    });
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({ tableHeader: true, children: block.header.map((h) => cell(h, true)) }),
      ...block.rows.map((row) => new TableRow({ children: row.map((c) => cell(String(c), false)) })),
    ],
  });
}

function blockParagraphs(block: Block, theme: Theme, pictures: Map<string, PictureInfo>): (Paragraph | Table)[] {
  switch (block.type) {
    case 'heading': {
      const level = block.level ?? 2;
      return [new Paragraph({ heading: level === 1 ? HeadingLevel.HEADING_1 : level === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_2, children: [new TextRun({ text: block.text })] })];
    }
    case 'text':
      return [para(block.text, theme)];
    case 'quote':
      return [new Paragraph({ indent: { left: 720 }, spacing: { after: 160 }, children: [new TextRun({ text: `\u201C${block.text}\u201D`, italics: true, font: theme.fonts.heading, size: (theme.scale.heading) * 2, color: hex(theme.colors.accent) })] }),
        ...(block.by ? [para(`\u2014 ${block.by}`, theme, { color: theme.colors.muted })] : [])];
    case 'bullets':
      return block.items.map((t) => new Paragraph({ bullet: { level: 0 }, spacing: { after: 80 }, children: [new TextRun({ text: t, font: theme.fonts.body, size: theme.scale.body * 2 })] }));
    case 'stat':
      return [
        new Paragraph({ spacing: { after: 40 }, children: [new TextRun({ text: block.value, bold: true, font: theme.fonts.heading, size: theme.scale.heading * 2, color: hex(theme.colors.accent) })] }),
        para(block.label, theme, { color: theme.colors.muted }),
      ];
    case 'table':
      return [...(block.caption ? [para(block.caption, theme, { size: theme.scale.caption, italic: true, color: theme.colors.muted })] : []), table(block, theme), new Paragraph({ children: [] })];
    case 'chart': {
      const head = ['', ...block.series.map((s) => s.name)];
      const data = block.categories.map((c, i) => [c, ...block.series.map((s) => String(s.values[i]))]);
      return [
        para(`Chart: ${block.title ?? block.series.map((s) => s.name).join(', ')}`, theme, { size: theme.scale.caption, italic: true, color: theme.colors.muted }),
        table({ type: 'table', header: head, rows: data }, theme),
        new Paragraph({ children: [] }),
      ];
    }
    case 'image': {
      const pic = pictures.get(block.path);
      if (!pic) return [];
      const width = Math.min(6.2, block.width ?? 5);
      const fit = fitInside(pic.width, pic.height, width, 6.5);
      return [
        new Paragraph({
          children: [new ImageRun({ type: pic.type, data: pic.data, transformation: { width: Math.round(fit.w * 96), height: Math.round(fit.h * 96) }, altText: { name: block.alt, description: block.alt, title: block.alt } })],
        }),
      ];
    }
  }
}

export async function writeReport(doc: DocumentModel, pictures: Map<string, PictureInfo>): Promise<Buffer> {
  const theme = themeFor(doc.theme);
  const margin = Math.round(theme.margin * TWIPS_PER_INCH);
  const pages = doc.pages ?? [];
  const children: (Paragraph | Table)[] = [];
  const headings = pages.filter((p) => p.title).map((p) => p.title as string);

  children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: doc.title })] }));
  if (headings.length >= 3) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: 'Contents' })] }));
    headings.forEach((h, i) => children.push(para(`${i + 1}. ${h}`, theme)));
  }
  pages.forEach((page, i) => {
    // Each page starts on a new sheet through the heading, not through an empty paragraph with a break in it.
    if (page.title) children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: i > 0 || headings.length >= 3, children: [new TextRun({ text: page.title })] }));
    else if (i > 0 || headings.length >= 3) children.push(new Paragraph({ pageBreakBefore: true, children: [] }));
    for (const block of page.blocks) children.push(...blockParagraphs(block, theme, pictures));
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
