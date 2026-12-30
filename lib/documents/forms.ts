/**
 * A letter and meeting minutes: a report written in its own layout. A letter has the date and the recipient above
 * the body, a greeting, the body, and a sign-off. Minutes have the meeting details, the attendees, then the agenda
 * and the actions in the order the page gives them.
 */
import { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, BorderStyle } from 'docx';
import type { DocumentModel, Block } from './model';
import { themeFor, type Theme } from './themes';
import { blockParagraphs, hex, pageFooter, para } from './docx';
import { wordTheme } from './wordType';
import type { PictureInfo } from './image';

const TWIPS = 1440;

function line(text: string, theme: Theme, opts: { bold?: boolean; after?: number } = {}): Paragraph {
  return new Paragraph({ spacing: { after: opts.after ?? 0 }, children: [new TextRun({ text, font: theme.fonts.body, size: theme.scale.body * 2, bold: opts.bold, color: hex(theme.colors.ink) })] });
}

/** A heading in the theme's type, with room above it so it stands apart from the list or table before it. */
function sectionHeading(text: string, theme: Theme): Paragraph {
  return new Paragraph({
    keepNext: true,
    spacing: { before: 320, after: 120 },
    children: [new TextRun({ text, font: theme.fonts.heading, size: theme.scale.heading * 2, bold: true, color: hex(theme.colors.ink) })],
  });
}

/** A gap between blocks, so a list or table does not run into the text after it. */
const gap = (): Paragraph => new Paragraph({ spacing: { before: 0, after: 160 }, children: [] });

function bodyOf(doc: DocumentModel, theme: Theme, pictures: Map<string, PictureInfo>): (Paragraph | Table)[] {
  const blocks: Block[] = (doc.pages ?? []).flatMap((p) => p.blocks);
  return blocks.flatMap((b, i) => blockParagraphs(b, theme, pictures, blocks[i + 1]));
}

/**
 * A letter in the order a reader expects: the sender at the top, the date, the recipient, the subject in bold, the
 * greeting, the body, the closing with room to sign, the signer and role, and the enclosure. Nothing follows that.
 */
function letter(doc: DocumentModel, theme: Theme, pictures: Map<string, PictureInfo>): (Paragraph | Table)[] {
  const d = doc.letter ?? {};
  const out: (Paragraph | Table)[] = [];
  // The sender block starts with the sender's name, then the role and address. The name may appear again under the
  // closing, and the role is not repeated under the signature when it is already at the top.
  const sender = d.from?.length ? d.from : doc.author ? [doc.author] : [];
  const roleAtTop = !!d.signerRole && sender.includes(d.signerRole);
  sender.forEach((l, i) => out.push(line(l, theme, { bold: i === 0, after: i === sender.length - 1 ? 280 : 0 })));
  if (d.date) out.push(line(d.date, theme, { after: 280 }));
  for (const t of d.to ?? []) out.push(line(t, theme));
  if (d.to?.length) out.push(new Paragraph({ spacing: { after: 280 }, children: [] }));
  const subject = d.subject ?? doc.pages?.[0]?.title ?? doc.title;
  out.push(new Paragraph({ spacing: { after: 240 }, children: [new TextRun({ text: subject, bold: true, font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) })] }));
  if (d.greeting) out.push(line(d.greeting, theme, { after: 200 }));
  // The last paragraph keeps with the closing, so a sign-off never stands alone at the top of a page.
  const bodyBlocks: Block[] = (doc.pages ?? []).flatMap((p) => p.blocks);
  const lastBody = bodyBlocks[bodyBlocks.length - 1];
  if (lastBody?.type === 'text') out.push(...bodyOf({ ...doc, pages: [{ blocks: bodyBlocks.slice(0, -1) }] }, theme, pictures), para(lastBody.text, theme, { keepNext: true, after: 140 }));
  else out.push(...bodyOf(doc, theme, pictures));
  if (d.signOff) out.push(new Paragraph({ keepNext: true, spacing: { before: 240, after: 600 }, children: [new TextRun({ text: d.signOff, font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) })] }));
  if (d.signer) out.push(line(d.signer, theme, { bold: true, after: d.signerRole ? 0 : 0 }));
  if (d.signerRole && !roleAtTop) out.push(line(d.signerRole, theme));
  if (d.enclosed) out.push(new Paragraph({ spacing: { before: 360 }, children: [new TextRun({ text: /^enclosed/i.test(d.enclosed) ? d.enclosed : `Enclosed: ${d.enclosed}`, font: theme.fonts.body, size: theme.scale.caption * 2, color: hex(theme.colors.muted) })] }));
  return out;
}

/** A decision: a bold label, then the decision, set close under its item. */
function decisionLine(text: string, theme: Theme): Paragraph {
  const rest = text.replace(/^Decision:\s*/, '');
  return new Paragraph({ spacing: { before: 60, after: 160 }, children: [
    new TextRun({ text: 'Decision: ', bold: true, font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) }),
    new TextRun({ text: rest, font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) }),
  ] });
}

function minutes(doc: DocumentModel, theme: Theme, pictures: Map<string, PictureInfo>): (Paragraph | Table)[] {
  const m = doc.minutes ?? {};
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const rule = { style: BorderStyle.SINGLE, size: 4, color: hex(theme.colors.rule) };
  const meta = [['Meeting', m.meeting], ['Date', m.date], ['Place', m.place], ['Next meeting', m.nextMeeting]].filter((r): r is [string, string] => Boolean(r[1]));
  // The title uses the same bold title style as the other Word files, set on the run so it does not fall back to the
  // library's default Title, which is lighter and larger.
  const title = new Paragraph({ heading: HeadingLevel.TITLE, spacing: { after: 240 }, children: [new TextRun({ text: doc.title, font: theme.fonts.heading, size: theme.scale.display * 2, bold: true, color: hex(theme.colors.ink) })] });
  const out: (Paragraph | Table)[] = [title];
  if (meta.length) {
    out.push(new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: { top: rule, bottom: rule, left: none, right: none, insideHorizontal: none, insideVertical: none },
      rows: meta.map(([k, v]) => new TableRow({ children: [
        new TableCell({ width: { size: 22, type: WidthType.PERCENTAGE }, margins: { top: 60, bottom: 60, left: 0, right: 120 }, children: [line(k, theme, { bold: true })] }),
        new TableCell({ width: { size: 78, type: WidthType.PERCENTAGE }, margins: { top: 60, bottom: 60, left: 120, right: 0 }, children: [line(v, theme)] }),
      ] })),
    }));
    out.push(gap());
  }
  if (m.attendees?.length) {
    out.push(sectionHeading('Attendees', theme));
    m.attendees.forEach((a, i) => out.push(new Paragraph({ bullet: { level: 0 }, spacing: { after: i === m.attendees!.length - 1 ? 160 : 60 }, children: [new TextRun({ text: a, font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) })] })));
  }
  for (const page of doc.pages ?? []) {
    if (page.title) out.push(sectionHeading(page.title, theme));
    page.blocks.forEach((b, i) => {
      const next = page.blocks[i + 1];
      if (b.type === 'text' && /^Decision:/.test(b.text)) {
        out.push(decisionLine(b.text, theme));
        return;
      }
      out.push(...blockParagraphs(b, theme, pictures, next));
      // A paragraph of text already carries its own gap after it, so a spacer would make a double gap. No spacer before a
      // decision either: it sits close under the item it decides.
      if (b.type !== 'table' && b.type !== 'text' && !(next?.type === 'text' && /^Decision:/.test(next.text))) out.push(gap());
    });
  }
  return out;
}

export async function writeForm(doc: DocumentModel, pictures: Map<string, PictureInfo>): Promise<Buffer> {
  const theme = wordTheme(themeFor(doc.theme));
  const margin = Math.round(theme.margin * TWIPS);
  const children = doc.form === 'minutes' ? minutes(doc, theme, pictures) : letter(doc, theme, pictures);
  const document = new Document({
    creator: doc.author ?? 'Codoptic',
    title: doc.title,
    styles: { default: { document: { run: { font: theme.fonts.body, size: theme.scale.body * 2, color: hex(theme.colors.ink) } } } },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: margin, bottom: margin, left: margin, right: margin } } }, footers: { default: pageFooter(theme), first: pageFooter(theme) }, children }],
  });
  return Buffer.from(await Packer.toBuffer(document));
}
