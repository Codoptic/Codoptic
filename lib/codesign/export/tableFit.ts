/**
 * Checks that every table of a PowerPoint file sits on its slide. LibreOffice drops the words of a table row that falls past the
 * bottom or the right edge, so such a row leaves no word in the drawn page and the word check alone would not see it. The check
 * reads each table's frame from the file, and the words of each cell from the drawn page.
 */
import type { DrawnIssue, DrawnPage } from './drawnCheck';
import { readZip } from './zip';

/** EMU per point: one inch is 914400 EMU and 72 points. */
const EMU_PER_PT = 12700;
/** A table may sit this many points past the edge (rounding) before it counts as past it. */
const EDGE_TOLERANCE_PT = 1;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e.toLowerCase()] ?? _;
  });
}

/** Words compared without case, spacing or width forms, so a drawn word matches the file's word. */
export function comparable(text: string): string {
  return decode(text).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

/**
 * A cell whose words can be read back from the drawn page: Latin letters, figures, punctuation and signs. Han, kana and similar
 * characters are often drawn with a fallback font whose text the PDF does not map back, so their cells are checked by position only.
 */
const READABLE = /^[\p{Script=Latin}\p{N}\p{P}\p{S}\s]*$/u;

interface TableFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  cells: string[];
}

/** Every table on a slide: its frame in points and the words of each cell, in reading order. */
export function tablesOfSlide(xml: string): TableFrame[] {
  const frames = xml.match(/<p:graphicFrame>[\s\S]*?<\/p:graphicFrame>/g) ?? [];
  return frames.filter((f) => f.includes('<a:tbl>')).map((frame) => {
    const off = /<a:off x="(-?\d+)" y="(-?\d+)"/.exec(frame);
    const ext = /<a:ext cx="(\d+)" cy="(\d+)"/.exec(frame);
    const cols = [...frame.matchAll(/<a:gridCol w="(\d+)"/g)].reduce((sum, m) => sum + Number(m[1]), 0);
    const rows = [...frame.matchAll(/<a:tr h="(\d+)"/g)].reduce((sum, m) => sum + Number(m[1]), 0);
    const cells = [...frame.matchAll(/<a:tc(?=[\s>])[^>]*>([\s\S]*?)<\/a:tc>/g)]
      .map((m) => [...(m[1] ?? '').matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((t) => t[1]).join(''))
      .filter((t) => comparable(t).length > 0);
    return {
      x: Number(off?.[1] ?? 0) / EMU_PER_PT,
      y: Number(off?.[2] ?? 0) / EMU_PER_PT,
      w: cols > 0 ? cols / EMU_PER_PT : Number(ext?.[1] ?? 0) / EMU_PER_PT,
      h: rows > 0 ? rows / EMU_PER_PT : Number(ext?.[2] ?? 0) / EMU_PER_PT,
      cells: cells.map((c) => decode(c)),
    };
  });
}

/**
 * The table issues of a PowerPoint file, one per table that runs past an edge: its frame is outside the slide, or some of its
 * cells' words are not drawn on the page. Slide n is compared with page n of the drawn PDF.
 */
export function checkTableFit(file: Uint8Array, pages: DrawnPage[]): DrawnIssue[] {
  const zip = readZip(Buffer.from(file));
  const text = (name: string) => zip.find((e) => e.name === name)?.bytes.toString('utf8') ?? '';
  const size = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(text('ppt/presentation.xml'));
  const slideW = Number(size?.[1] ?? 0) / EMU_PER_PT;
  const slideH = Number(size?.[2] ?? 0) / EMU_PER_PT;
  const slides = zip
    .map((e) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(e.name))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);
  const issues: DrawnIssue[] = [];
  slides.forEach((n, index) => {
    const page = pages[index];
    const drawn = comparable((page?.boxes ?? []).map((b) => b.text).join(''));
    for (const table of tablesOfSlide(text(`ppt/slides/slide${n}.xml`))) {
      const right = table.x + table.w > slideW + EDGE_TOLERANCE_PT;
      const bottom = table.y + table.h > slideH + EDGE_TOLERANCE_PT;
      const missing = page ? table.cells.filter((c) => READABLE.test(c) && !drawn.includes(comparable(c))) : table.cells.filter((c) => READABLE.test(c));
      if (!right && !bottom && missing.length === 0) continue;
      const edge = right ? 'right' : 'bottom';
      const example = missing[0] ? `, for example "${missing[0].slice(0, 30)}"` : '';
      const count = missing.length ? ` ${missing.length === 1 ? 'One cell is' : `${missing.length} cells are`} not on the slide${example}.` : '';
      issues.push({ page: index + 1, kind: 'off-page', detail: `a table runs past the ${edge} edge of the slide.${count}` });
    }
  });
  return issues;
}
