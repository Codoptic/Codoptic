/** Hand-built Word parts for the editor tests: split runs, tracked-change input and comments. Invented text only. */
import { zipOf } from './fixtures';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

export const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;

export function docxWithBody(body: string, extra: Record<string, string> = {}): Buffer {
  return zipOf({
    '[Content_Types].xml': CONTENT_TYPES,
    '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W}><w:body>${body}</w:body></w:document>`,
    ...extra,
  });
}

/** One paragraph split over five runs, two of them formatted. The text reads: The quick brown fox jumps. */
export const SPLIT_PARAGRAPH = `<w:p><w:r><w:t xml:space="preserve">The qu</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">ick brown </w:t></w:r><w:r><w:t>fo</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">x jum</w:t></w:r><w:r><w:t>ps</w:t></w:r></w:p>`;

export const COMMENTS = `<?xml version="1.0" encoding="UTF-8"?><w:comments ${W}><w:comment w:id="0" w:author="Invented Reviewer"><w:p><w:r><w:t>Please check this figure.</w:t></w:r></w:p></w:comment></w:comments>`;

export const COMMENTED_PARAGRAPH = `<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Figure to check: 120.</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`;
