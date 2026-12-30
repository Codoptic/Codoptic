/**
 * Right-to-left text. A document whose words are mostly Arabic or Hebrew is set right to left as a whole: its paragraphs,
 * lists, tables, headers and footers in Word, and the sheet view in Excel. Mixed text (an English name in an Arabic line)
 * keeps its own order through the Unicode bidirectional algorithm, which the office programs apply on their own.
 */
import type { DocumentModel } from './model';
import { readZip, writeZip, type ZipEntry } from './zip';

const RTL_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u;
const LETTER = /\p{L}/u;

/** True when most letters in the text are right-to-left letters (Arabic, Hebrew and related scripts). */
export function isRightToLeft(text: string): boolean {
  let rtl = 0;
  let letters = 0;
  for (const ch of text) {
    if (RTL_LETTER.test(ch)) rtl++;
    else if (LETTER.test(ch)) letters++;
  }
  return rtl > 0 && rtl >= letters;
}

/** Every string in the document's content, joined: titles, text, bullets, table cells, sheet cells. */
export function documentText(doc: DocumentModel): string {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk({ title: doc.title, pages: doc.pages, sheets: doc.sheets, letter: doc.letter, minutes: doc.minutes });
  return out.join(' ');
}

export const documentIsRightToLeft = (doc: DocumentModel): boolean => isRightToLeft(documentText(doc));

/** Puts a right-to-left mark on each paragraph, table, header and footer of a Word file. */
export function rightToLeftDocx(bytes: Buffer): Promise<Buffer> {
  return readZip(bytes).then((entries) =>
    writeZip(entries.map((e): ZipEntry => (/^word\/(document|header\d*|footer\d*)\.xml$/.test(e.path) ? { path: e.path, data: Buffer.from(markWordXml(e.data.toString('utf8')), 'utf8') } : e))),
  );
}

/** Adds bidi to every paragraph's properties (in schema order) and bidiVisual to every table. */
export function markWordXml(xml: string): string {
  let out = xml.replace(/<w:pPr>([\s\S]*?)<\/w:pPr>/g, (whole, inner: string) => {
    // A visual alignment written for left-to-right text (right, left) becomes start and end, which mean right and left
    // in a right-to-left paragraph. Writing "right" there would put a Word or LibreOffice paragraph on the left.
    const aligned = inner.replace(/<w:jc w:val="right"\/>/g, '<w:jc w:val="start"/>').replace(/<w:jc w:val="left"\/>/g, '<w:jc w:val="end"/>');
    if (aligned.includes('<w:bidi/>')) return aligned === inner ? whole : `<w:pPr>${aligned}</w:pPr>`;
    const at = aligned.search(/<w:(adjustRightInd|snapToGrid|spacing|ind|contextualSpacing|mirrorIndents|suppressOverlap|jc|textDirection|textAlignment|textboxTightWrap|outlineLvl|divId|cnfStyle|rPr|sectPr|pPrChange)\b/);
    const next = at < 0 ? aligned + '<w:bidi/>' : aligned.slice(0, at) + '<w:bidi/>' + aligned.slice(at);
    return `<w:pPr>${next}</w:pPr>`;
  });
  // Paragraphs without properties get them, with the mark.
  out = out.replace(/(<w:p(?: [^>]*)?>)(?!<w:pPr>)/g, '$1<w:pPr><w:bidi/></w:pPr>');
  // Tables read from the right: the first column is on the right.
  out = out.replace(/<w:tblPr>(<w:tblStyle [^>]*\/>)?(?!<w:bidiVisual\/>)/g, (_m, style: string | undefined) => `<w:tblPr>${style ?? ''}<w:bidiVisual/>`);
  return out;
}

/** Sets the sheets of an Excel file to read right to left. */
export function rightToLeftXlsx(bytes: Buffer): Promise<Buffer> {
  return readZip(bytes).then((entries) =>
    writeZip(entries.map((e): ZipEntry => (/^xl\/worksheets\/sheet\d+\.xml$/.test(e.path) ? { path: e.path, data: Buffer.from(e.data.toString('utf8').replace(/<sheetView\b(?![^>]*rightToLeft)/g, '<sheetView rightToLeft="1"'), 'utf8') } : e))),
  );
}
