/** Test-only builders for PDF and Word files, so no real document is needed in the repository. */
import { Document, Packer, Paragraph, TextRun } from 'docx';

const escape = (text: string) => text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/**
 * A small PDF with one page per entry. An empty entry is a page with no text layer. `locked` adds an encryption
 * dictionary that no empty password opens. Cross-reference offsets are left approximate: PDF readers rebuild them.
 */
export function makePdf(pages: string[], options: { title?: string; locked?: boolean } = {}): Buffer {
  const objects: string[] = [];
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(' ');
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  pages.forEach((text, index) => {
    const content = text
      .split('\n')
      .map((line, row) => `BT /F1 12 Tf 72 ${720 - row * 16} Td (${escape(line)}) Tj ET`)
      .join('\n');
    objects[4 + index * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`;
    objects[5 + index * 2] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  const infoAt = objects.length;
  objects[infoAt] = `<< /Title (${escape(options.title ?? '')}) >>`;
  let trailer = `/Root 1 0 R /Info ${infoAt} 0 R`;
  if (options.locked) {
    const encryptAt = objects.length;
    objects[encryptAt] = `<< /Filter /Standard /V 1 /R 2 /O <${'00'.repeat(32)}> /U <${'11'.repeat(32)}> /P -4 /Length 40 >>`;
    trailer += ` /Encrypt ${encryptAt} 0 R`;
  }
  let body = '%PDF-1.4\n';
  for (let number = 1; number < objects.length; number++) body += `${number} 0 obj\n${objects[number] ?? '<< >>'}\nendobj\n`;
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \ntrailer\n<< /Size ${objects.length} ${trailer} >>\nstartxref\n0\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** A Word document with one paragraph per entry. */
export async function makeDocx(paragraphs: string[]): Promise<Buffer> {
  const doc = new Document({ sections: [{ children: paragraphs.map((text) => new Paragraph({ children: [new TextRun(text)] })) }] });
  return Buffer.from(await Packer.toBuffer(doc));
}
