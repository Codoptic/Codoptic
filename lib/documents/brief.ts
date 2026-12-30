/**
 * A one-page brief: the title, one lead sentence across the top, then two columns. The left column holds the words,
 * the right holds the figures and tables. It is a layout of its own, not a report cut short.
 */
import { Document, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType, BorderStyle, AlignmentType, Footer, PageNumber } from 'docx';
import type { Block, DocumentModel } from './model';
import { themeFor, type Theme } from './themes';
import { blockParagraphs, hex, para } from './docx';
import type { PictureInfo } from './image';

const TWIPS = 1440;
const FIGURES: Block['type'][] = ['stat', 'table', 'chart', 'image'];

/** The page's blocks, split: the first text is the lead; figures go right, words go left. */
export function splitBrief(blocks: Block[]): { lead?: string; left: Block[]; right: Block[] } {
  const leadIndex = blocks.findIndex((b) => b.type === 'text');
  const lead = leadIndex >= 0 ? (blocks[leadIndex] as { text: string }).text : undefined;
  const rest = blocks.filter((_, i) => i !== leadIndex);
  return { lead, left: rest.filter((b) => !FIGURES.includes(b.type)), right: rest.filter((b) => FIGURES.includes(b.type)) };
}

function column(blocks: Block[], theme: Theme, pictures: Map<string, PictureInfo>, widthPct: number): TableCell {
  const children = blocks.flatMap((b, i) => blockParagraphs(b, theme, pictures, blocks[i + 1]));
  return new TableCell({
    width: { size: widthPct, type: WidthType.PERCENTAGE },
    margins: { top: 0, bottom: 0, left: 0, right: 280 },
    children: children.length ? (children as (Paragraph | Table)[]) : [new Paragraph({ children: [] })],
  });
}

export async function writeBrief(doc: DocumentModel, pictures: Map<string, PictureInfo>): Promise<Buffer> {
  // A brief is read at a larger size than a report, so one page holds its words and figures at a readable size.
  const base = themeFor(doc.theme);
  const theme: Theme = { ...base, scale: { ...base.scale, body: base.scale.body + 2 } };
  const page = doc.pages?.[0];
  const parts = splitBrief(page?.blocks ?? []);
  const margin = Math.round(theme.margin * TWIPS);
  const top: Paragraph[] = [
    new Paragraph({ spacing: { after: 120 }, children: [new TextRun({ text: doc.title, font: theme.fonts.heading, size: theme.scale.title * 2, bold: true, color: hex(theme.colors.ink) })] }),
  ];
  if (page?.title) top.push(para(page.title, theme, { size: theme.scale.caption, color: theme.colors.muted, after: 200 }));
  if (parts.lead) top.push(new Paragraph({ spacing: { after: 360 }, children: [new TextRun({ text: parts.lead, font: theme.fonts.heading, size: (theme.scale.heading + 6) * 2, color: hex(theme.colors.accent) })] }));
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const detail = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none },
    rows: [new TableRow({ children: [column(parts.left, theme, pictures, 56), column(parts.right, theme, pictures, 44)] })],
  });
  const footer = new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ children: [PageNumber.CURRENT], size: theme.scale.caption * 2, color: hex(theme.colors.muted), font: theme.fonts.body })] })] });
  const document = new Document({
    creator: doc.author ?? 'Codoptic',
    title: doc.title,
    styles: { default: { document: { run: { font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) } } } },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: margin, bottom: margin, left: margin, right: margin } } },
      footers: { default: footer },
      children: [...top, detail],
    }],
  });
  return Buffer.from(await Packer.toBuffer(document));
}
