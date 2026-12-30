/**
 * Reads a Word document into plain text with locators: [p4] for paragraphs in document order, [t1 r2 c3] for table
 * cells. Tracked insertions and deletions are shown as [inserted: …] and [deleted: …]; comments are listed with the
 * paragraph they sit on; headers, footers and pictures are named.
 */
import type { OpenedPackage } from '../office/package';
import { childElements, attr, textContent, type XmlElement } from '../office/xml';
import { numberedParts } from '../office/package';

const W = 'w:';

/** The text of a paragraph, with tracked changes marked. `comments` collects comment ids anchored in it. */
export function paragraphText(p: XmlElement, comments: Set<string> = new Set()): string {
  // Segments of plain, inserted and deleted text. Neighbours with the same mark are joined, so a word Word split is shown whole.
  const segments: { mark: '' | 'ins' | 'del'; text: string }[] = [];
  const add = (mark: '' | 'ins' | 'del', text: string) => {
    if (!text) return;
    const last = segments[segments.length - 1];
    if (last && last.mark === mark) last.text += text;
    else segments.push({ mark, text });
  };
  const walk = (el: XmlElement, mark: '' | 'ins' | 'del') => {
    for (const kid of el.children) {
      if (!('name' in kid)) continue;
      if (kid.name === `${W}t` || kid.name === `${W}delText`) add(mark, textContent(kid));
      else if (kid.name === `${W}tab`) add(mark, '\t');
      else if (kid.name === `${W}br` || kid.name === `${W}cr`) add(mark, '\n');
      else if (kid.name === `${W}commentRangeStart`) comments.add(attr(kid, `${W}id`) ?? '');
      else if (kid.name === `${W}ins`) walk(kid, 'ins');
      else if (kid.name === `${W}del`) walk(kid, 'del');
      else if (kid.name === `${W}drawing` || kid.name === `${W}pict`) add(mark, pictureName(kid));
      else if (kid.name === `${W}pPr`) continue;
      else walk(kid, mark);
    }
  };
  walk(p, '');
  return segments.map((s) => (s.mark ? `[${s.mark === 'ins' ? 'inserted' : 'deleted'}: ${s.text}]` : s.text)).join('');
}

function pictureName(el: XmlElement): string {
  const docPr = findFirst(el, 'wp:docPr') ?? findFirst(el, 'v:imagedata');
  const name = docPr ? attr(docPr, 'name') ?? attr(docPr, 'o:title') : undefined;
  const alt = docPr ? attr(docPr, 'descr') : undefined;
  return ` [picture${name ? `: ${name}` : ''}${alt ? `, ${alt}` : ''}]`;
}

function findFirst(el: XmlElement, name: string): XmlElement | undefined {
  for (const kid of childElements(el)) {
    if (kid.name === name) return kid;
    const deeper = findFirst(kid, name);
    if (deeper) return deeper;
  }
  return undefined;
}

function styleOf(p: XmlElement): string {
  const pPr = childElements(p, `${W}pPr`)[0];
  const style = pPr ? childElements(pPr, `${W}pStyle`)[0] : undefined;
  return style ? attr(style, `${W}val`) ?? '' : '';
}

function isList(p: XmlElement): boolean {
  const pPr = childElements(p, `${W}pPr`)[0];
  return !!(pPr && childElements(pPr, `${W}numPr`).length);
}

export interface WordReading {
  text: string;
  paragraphs: number;
  tables: number;
  comments: number;
}

/** Every paragraph of the body in document order, with where it sits. Reader and editor both number from here. */
export interface WordParagraph {
  index: number;
  p: XmlElement;
  /** The element that holds the paragraph: the body, a cell or a content control. */
  parent: XmlElement;
  table?: { table: number; row: number; col: number };
}

export function wordParagraphs(doc: XmlElement): WordParagraph[] {
  const body = childElements(doc, `${W}body`)[0];
  const out: WordParagraph[] = [];
  let tIndex = 0;
  const walk = (el: XmlElement) => {
    for (const kid of childElements(el)) {
      if (kid.name === `${W}p`) out.push({ index: out.length + 1, p: kid, parent: el });
      else if (kid.name === `${W}tbl`) {
        tIndex += 1;
        const table = tIndex;
        childElements(kid, `${W}tr`).forEach((row, r) => {
          childElements(row, `${W}tc`).forEach((cell, c) => {
            for (const cp of childElements(cell, `${W}p`)) out.push({ index: out.length + 1, p: cp, parent: cell, table: { table, row: r + 1, col: c + 1 } });
          });
        });
      } else if (kid.name === `${W}sdt`) {
        const content = childElements(kid, `${W}sdtContent`)[0];
        if (content) walk(content);
      }
    }
  };
  if (body) walk(body);
  return out;
}

export function readWord(pkg: OpenedPackage): WordReading {
  const doc = pkg.xml('word/document.xml');
  if (!doc) return { text: 'The document has no body.', paragraphs: 0, tables: 0, comments: 0 };
  const lines: string[] = [];
  const anchored = new Map<string, string>();
  const comments = commentsOf(pkg);
  const list = wordParagraphs(doc);
  let tables = 0;
  for (const entry of list) {
    const ids = new Set<string>();
    const text = paragraphText(entry.p, ids);
    for (const id of ids) if (id) anchored.set(id, `p${entry.index}`);
    if (entry.table) {
      if (entry.table.table > tables) {
        tables = entry.table.table;
        lines.push(`[t${entry.table.table}] table`);
      }
      lines.push(`[t${entry.table.table} r${entry.table.row} c${entry.table.col}, p${entry.index}] ${text.trim()}`);
      continue;
    }
    if (!text.trim()) continue;
    const style = styleOf(entry.p);
    const heading = /^Heading\s?(\d)$/i.exec(style);
    const kind = heading ? `heading ${heading[1]}` : /^Title$/i.test(style) ? 'title' : isList(entry.p) ? 'list' : '';
    lines.push(`[p${entry.index}${kind ? ` ${kind}` : ''}] ${text}`);
  }
  const notes: string[] = [];
  for (const name of numberedParts(pkg, /^word\/(header|footer)\d+\.xml$/)) {
    const part = pkg.xml(name);
    const text = part ? textContent(part).trim() : '';
    if (text) notes.push(`[${name.includes('header') ? 'header' : 'footer'}] ${text}`);
  }
  for (const [id, info] of comments) {
    const at = anchored.get(id);
    notes.push(`[comment ${id}${at ? ` on ${at}` : ''}${info.author ? `, by ${info.author}` : ''}] ${info.text}`);
  }
  return { text: [...lines, ...notes].join('\n'), paragraphs: list.length, tables, comments: comments.size };
}

export function commentsOf(pkg: OpenedPackage): Map<string, { author: string; text: string }> {
  const out = new Map<string, { author: string; text: string }>();
  const root = pkg.xml('word/comments.xml');
  if (!root) return out;
  const comments = childElements(root, `${W}comment`);
  for (const c of comments) {
    const id = attr(c, `${W}id`) ?? '';
    const text = childElements(c, `${W}p`).map((p) => paragraphText(p)).join(' ').trim();
    out.set(id, { author: attr(c, `${W}author`) ?? '', text });
  }
  return out;
}
