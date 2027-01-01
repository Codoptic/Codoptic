/**
 * SVG from measured boxes: one file per board. Text stays text, one <text> per line, placed where the browser drew each line,
 * with its font family named. Solid fills and pictures are kept; shadows, gradients and borders are not, and the note says so.
 * This is not a browser page inside <foreignObject>: design tools cannot open that.
 */
import type { Browser } from 'playwright';
import { FLUID_VIEWPORT_H, closeBrowser, openBrowser, settlePage } from '../look/draw';
import type { Design } from '../types';
import { designHtml } from './html';

export type SvgItem =
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fill: string; rx: number }
  | { kind: 'image'; x: number; y: number; w: number; h: number; href: string }
  | { kind: 'text'; x: number; y: number; w: number; text: string; family: string; size: number; weight: string; fill: string };

/** XML escaping for text and attribute values: the five characters that can end or break an element. */
export function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

const num = (n: number): string => (Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '0');

/** A picture address is kept only when it is a data address of an image, so the file never reaches outside. */
export function safeHref(href: string): string | undefined {
  return /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(href) ? href : undefined;
}

/** The SVG document. Every string from the design is escaped; an unsafe picture address is left out. */
export function svgDocument(width: number, height: number, items: SvgItem[], title: string): string {
  const body = items.map((item) => {
    if (item.kind === 'rect') {
      const rx = item.rx > 0 ? ` rx="${num(item.rx)}"` : '';
      return `<rect x="${num(item.x)}" y="${num(item.y)}" width="${num(item.w)}" height="${num(item.h)}"${rx} fill="${escapeXml(item.fill)}"/>`;
    }
    if (item.kind === 'image') {
      const href = safeHref(item.href);
      if (!href) return '';
      return `<image x="${num(item.x)}" y="${num(item.y)}" width="${num(item.w)}" height="${num(item.h)}" preserveAspectRatio="none" href="${href}"/>`;
    }
    const weight = item.weight && item.weight !== '400' ? ` font-weight="${escapeXml(item.weight)}"` : '';
    // textLength fixes the line to the width the browser measured, so a program with other metrics keeps it in its place.
    const length = item.w > 0 ? ` textLength="${num(item.w)}" lengthAdjust="spacingAndGlyphs"` : '';
    return `<text x="${num(item.x)}" y="${num(item.y)}" font-family="${escapeXml(item.family)}" font-size="${num(item.size)}"${weight}${length} fill="${escapeXml(item.fill)}" xml:space="preserve">${escapeXml(item.text)}</text>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(width)}" height="${num(height)}" viewBox="0 0 ${num(width)} ${num(height)}">`,
    `<title>${escapeXml(title)}</title>`,
    ...body.filter(Boolean),
    '</svg>',
  ].join('\n');
}

/** Read in the page: every visible element's fills, pictures and lines of text, relative to the board's top left corner. */
export const SVG_IN_PAGE = `(() => {
  const main = document.querySelector('main') || document.querySelector('section[data-board]');
  const out = { items: [], gradients: 0, shadows: 0, borders: 0 };
  if (!main) return out;
  const origin = main.getBoundingClientRect();
  const rel = (r) => ({ x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height });
  for (const e of main.querySelectorAll('[data-cid]')) {
    if (e.getClientRects().length === 0) continue;
    const cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = rel(e.getBoundingClientRect());
    if (cs.backgroundImage && cs.backgroundImage !== 'none') out.gradients += 1;
    if (cs.boxShadow && cs.boxShadow !== 'none') out.shadows += 1;
    if (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') out.borders += 1;
    const bg = cs.backgroundColor;
    if (bg && bg !== 'rgba(0, 0, 0, 0)' && r.w > 0 && r.h > 0) {
      out.items.push({ kind: 'rect', ...r, fill: bg, rx: parseFloat(cs.borderTopLeftRadius) || 0 });
    }
    if (e.tagName === 'IMG') {
      out.items.push({ kind: 'image', ...r, href: e.currentSrc || e.getAttribute('src') || '' });
      continue;
    }
    for (const node of e.childNodes) {
      if (node.nodeType !== 3 || !node.data.trim()) continue;
      const lines = new Map();
      for (const m of node.data.matchAll(/\\S+/g)) {
        const wr = document.createRange();
        wr.setStart(node, m.index);
        wr.setEnd(node, m.index + m[0].length);
        const rects = [...wr.getClientRects()].filter((q) => q.height > 0);
        if (!rects.length) continue;
        const q = rects[0];
        const key = Math.round(q.top);
        if (!lines.has(key)) lines.set(key, { words: [], left: q.left, top: q.top, right: q.right });
        const line = lines.get(key);
        line.words.push(m[0]);
        line.right = Math.max(line.right, q.right);
      }
      const size = parseFloat(cs.fontSize) || 16;
      for (const line of lines.values()) {
        const text = line.words.join(' ');
        out.items.push({
          kind: 'text',
          x: line.left - origin.left,
          w: line.right - line.left,
          // The baseline sits about 80% of the font size below the top of the line box in Chromium's metrics.
          y: line.top - origin.top + size * 0.8,
          text: cs.textTransform === 'uppercase' ? text.toUpperCase() : text,
          family: cs.fontFamily,
          size,
          weight: cs.fontWeight,
          fill: cs.color,
        });
      }
    }
  }
  return out;
})()`;

export interface SvgResult {
  svg: string;
  notes: string[];
}

/** The plain-words notes for what the SVG could not keep. */
export function svgNotes(counts: { gradients: number; shadows: number; borders: number; missingPictures: number }): string[] {
  const notes = ['Text is kept as text, with its font named. Install that font to edit it the same way.'];
  const pairs: Array<[number, string]> = [
    [counts.shadows, 'shadow'],
    [counts.gradients, 'gradient'],
    [counts.borders, 'border'],
  ];
  for (const [n, word] of pairs) {
    if (n > 0) notes.push(`${n} ${word}${n === 1 ? ' was' : 's were'} not kept, because SVG here keeps solid fills only.`);
  }
  if (counts.missingPictures > 0) notes.push(`${counts.missingPictures} ${counts.missingPictures === 1 ? 'picture is' : 'pictures are'} not in the design, so ${counts.missingPictures === 1 ? 'it was' : 'they were'} left out.`);
  return notes;
}

/** One board as SVG, drawn in the headless browser from the offline document and read from its measured boxes. */
export async function exportBoardSvg(source: Design, boardId: string, assets: Record<string, string>, browser?: Browser): Promise<SvgResult> {
  const design = source;
  const board = design.boards.find((b) => b.id === boardId);
  if (!board) throw new Error(`There is no board "${boardId}".`);
  const owned = browser ? undefined : await openBrowser();
  const host = browser ?? owned!;
  try {
    const page = await host.newPage({ viewport: { width: Math.round(board.w), height: board.fluid ? FLUID_VIEWPORT_H : Math.round(board.h) } });
    try {
      await page.setContent(designHtml(design, [boardId], { assets }), { waitUntil: 'load' });
      await settlePage(page);
      const read = (await page.evaluate(SVG_IN_PAGE)) as { items: SvgItem[]; gradients: number; shadows: number; borders: number };
      const items = read.items.filter((item) => item.kind !== 'image' || safeHref(item.href) !== undefined);
      const missingPictures = read.items.filter((item) => item.kind === 'image' && safeHref(item.href) === undefined).length;
      const height = board.fluid ? Math.max(1, ...items.map((i) => ('h' in i ? i.y + i.h : i.y))) : board.h;
      const svg = svgDocument(board.w, height, items, board.name || design.title);
      return { svg, notes: svgNotes({ gradients: read.gradients, shadows: read.shadows, borders: read.borders, missingPictures }) };
    } finally {
      await page.close();
    }
  } finally {
    await closeBrowser(owned);
  }
}
