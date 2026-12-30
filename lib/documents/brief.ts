/**
 * A one-page brief: the title, one lead sentence across the top, then two columns. The left column holds the words,
 * the right holds the figures and tables. It is a layout of its own, not a report cut short.
 */
import { Document, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType, BorderStyle, HeightRule, ShadingType } from 'docx';
import type { Block, DocumentModel } from './model';
import { themeFor, type Theme } from './themes';
import { blockParagraphs, hex, pageFooter, para } from './docx';
import { wordTheme } from './wordType';
import type { PictureInfo } from './image';

const TWIPS = 1440;
/**
 * The page's blocks, split: the first text is the lead; the stats are the facts, drawn as one number row; words go in
 * the left column; tables, charts and pictures go across the page.
 */
export function splitBrief(blocks: Block[]): { lead?: string; left: Block[]; facts: Block[]; wide: Block[] } {
  const leadIndex = blocks.findIndex((b) => b.type === 'text');
  const lead = leadIndex >= 0 ? (blocks[leadIndex] as { text: string }).text : undefined;
  const rest = blocks.filter((_, i) => i !== leadIndex);
  const WIDE: Block['type'][] = ['table', 'chart', 'image'];
  return {
    lead,
    left: rest.filter((b) => !WIDE.includes(b.type) && b.type !== 'stat'),
    facts: rest.filter((b) => b.type === 'stat'),
    wide: rest.filter((b) => WIDE.includes(b.type)),
  };
}

/** The facts as one row of figures: each value large, its label small under it, the cells equal in width. */
function factRow(facts: Block[], theme: Theme): Table {
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const share = Math.floor(100 / facts.length);
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none },
    rows: [new TableRow({ children: facts.map((f) => {
      const stat = f as { value: string; label: string };
      return new TableCell({
        width: { size: share, type: WidthType.PERCENTAGE },
        margins: { top: 60, bottom: 60, left: 0, right: 200 },
        children: [
          new Paragraph({ spacing: { after: 40 }, children: [new TextRun({ text: stat.value, font: theme.fonts.heading, size: (theme.scale.heading + 8) * 2, bold: true, color: hex(theme.colors.accent) })] }),
          para(stat.label, theme, { size: theme.scale.caption, color: theme.colors.muted, after: 0 }),
        ],
      });
    }) })],
  });
}

/**
 * Draws the brief. `tight` is the second try for a brief that runs over one page: the words drop a point, and the
 * spaces above the facts, under the lead and round the notes shrink, so the contact and notes fit on the page.
 */
export async function writeBrief(doc: DocumentModel, pictures: Map<string, PictureInfo>, options: { tight?: boolean } = {}): Promise<Buffer> {
  const tight = options.tight === true;
  // A brief is read at a larger size than a report, so one page holds its words and figures at a readable size.
  // A brief is read at the top of the range, 11 pt, so one page holds its words and figures and fills down to the contact.
  const base = wordTheme(themeFor(doc.theme));
  const theme: Theme = { ...base, scale: { ...base.scale, body: tight ? 10 : 11 } };
  const page = doc.pages?.[0];
  const parts = splitBrief(page?.blocks ?? []);
  const margin = Math.round(theme.margin * TWIPS);
  const top: Paragraph[] = [
    new Paragraph({ spacing: { after: 120 }, children: [new TextRun({ text: doc.title, font: theme.fonts.heading, size: theme.scale.title * 2, bold: true, color: hex(theme.colors.ink) })] }),
  ];
  if (page?.title) top.push(para(page.title, theme, { size: theme.scale.caption, color: theme.colors.muted, after: 200 }));
  if (parts.lead) top.push(new Paragraph({ spacing: { after: tight ? 200 : 360 }, children: [new TextRun({ text: parts.lead, font: theme.fonts.heading, size: (theme.scale.heading + 9) * 2, color: hex(theme.colors.accent) })] }));
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  // Without a contact box the two columns fill the page down to the foot, so the page is used from top to bottom. With a
  // contact box the rows take the height their words need, and the box follows the content with no fixed height, so no
  // empty space is held above it.
  const usable = 11.69 - 2 * theme.margin;
  const notes = page?.notes?.trim();
  const topHeight = 3.6;
  const bodyHeight = usable - topHeight - 0.2;
  // The columns take their height; a full-width row holds any table, and it fills what is left.
  // Without a table or chart the columns take all the height left; with one, they share it with the wide row.
  const columnsHeight = Math.max(2.4, parts.wide.length ? bodyHeight * 0.45 : bodyHeight);
  const wideHeight = Math.max(1.5, bodyHeight - columnsHeight);
  const rows: TableRow[] = [];
  // The tight draw takes the height its words need: a fixed height that fills the page would push the last lines over.
  const fill = !notes && !tight;
  if (parts.facts.length) {
    rows.push(new TableRow({ children: [new TableCell({ columnSpan: 2, width: { size: 100, type: WidthType.PERCENTAGE }, margins: { top: 0, bottom: tight ? 120 : 240, left: 0, right: 0 }, children: [factRow(parts.facts, theme)] })] }));
  }
  // The ask sits in a band straight under the facts, so the page reads top to bottom with no empty middle. The words
  // then run the full width, and any space left over falls above the contact band, not between the parts.
  const aside = page?.aside ?? [];
  if (aside.length) {
    const askBlocks = aside.flatMap((b, i) => blockParagraphs(b, theme, pictures, aside[i + 1]));
    rows.push(new TableRow({ children: [new TableCell({
      columnSpan: 2,
      width: { size: 100, type: WidthType.PERCENTAGE },
      shading: { type: ShadingType.CLEAR, color: 'auto', fill: hex(theme.colors.surface) },
      margins: { top: 160, bottom: 160, left: 240, right: 240 },
      children: askBlocks as (Paragraph | Table)[],
    })] }));
    rows.push(new TableRow({ children: [new TableCell({ columnSpan: 2, width: { size: 100, type: WidthType.PERCENTAGE }, margins: { top: 0, bottom: 0, left: 0, right: 0 }, children: [new Paragraph({ spacing: { after: 120 }, children: [] })] })] }));
  }
  rows.push(new TableRow({
    ...(fill ? { height: { value: Math.round(columnsHeight * TWIPS), rule: HeightRule.ATLEAST } } : {}),
    children: [new TableCell({ columnSpan: 2, width: { size: 100, type: WidthType.PERCENTAGE }, margins: { top: 0, bottom: 0, left: 0, right: 0 }, children: (parts.left.length ? parts.left.flatMap((b, i) => blockParagraphs(b, theme, pictures, parts.left[i + 1])) : [new Paragraph({ children: [] })]) as (Paragraph | Table)[] })],
  }));
  if (parts.wide.length) {
    const wideBlocks = parts.wide.flatMap((b, i) => blockParagraphs(b, theme, pictures, parts.wide[i + 1]));
    rows.push(new TableRow({
      ...(fill ? { height: { value: Math.round(wideHeight * TWIPS), rule: HeightRule.ATLEAST } } : {}),
      children: [new TableCell({ columnSpan: 2, width: { size: 100, type: WidthType.PERCENTAGE }, margins: { top: 0, bottom: 0, left: 0, right: 0 }, children: wideBlocks as (Paragraph | Table)[] })],
    }));
  }
  if (notes) {
    rows.push(new TableRow({ children: [new TableCell({
      columnSpan: 2,
      width: { size: 100, type: WidthType.PERCENTAGE },
      shading: { type: ShadingType.CLEAR, color: 'auto', fill: hex(theme.colors.surface) },
      margins: { top: tight ? 100 : 200, bottom: tight ? 100 : 200, left: 240, right: 240 },
      children: [new Paragraph({ children: [new TextRun({ text: notes, font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) })] })],
    })] }));
  }
  const detail = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none },
    rows,
  });
  const document = new Document({
    creator: doc.author ?? 'Codoptic',
    title: doc.title,
    styles: { default: { document: { run: { font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) } } } },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: margin, bottom: margin, left: margin, right: margin } } },
      footers: { default: pageFooter(theme), first: pageFooter(theme) },
      // The brief is one page, and its title is drawn at the top of it, so the page is not given a running header.
      children: [...top, detail],
    }],
  });
  return Buffer.from(await Packer.toBuffer(document));
}
