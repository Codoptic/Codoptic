/**
 * Reads a PowerPoint deck slide by slide: title, text, tables, charts with their cached data, pictures and speaker
 * notes. Locators: [s2] for a slide, [s2 p5] for the fifth paragraph of that slide (counted across shapes and tables).
 */
import type { OpenedPackage } from '../office/package';
import { numberedParts, relsOf } from '../office/package';
import { attr, childElements, findAll, textContent, type XmlElement } from '../office/xml';

const A = 'a:';
const P = 'p:';
const C = 'c:';

export interface SlideParagraph {
  index: number;
  p: XmlElement;
  table?: { table: number; row: number; col: number };
}

/** Slide paragraphs in order, numbered the same way by the reader and the editor. */
export function slideParagraphs(slide: XmlElement): SlideParagraph[] {
  const all = findAll(slide, `${A}p`);
  const tableOf = new Map<XmlElement, { table: number; row: number; col: number }>();
  const tables = findAll(slide, `${A}tbl`);
  tables.forEach((tbl, ti) => {
    childElements(tbl, `${A}tr`).forEach((row, r) => {
      childElements(row, `${A}tc`).forEach((cell, c) => {
        for (const p of findAll(cell, `${A}p`)) tableOf.set(p, { table: ti + 1, row: r + 1, col: c + 1 });
      });
    });
  });
  return all.map((p, i) => ({ index: i + 1, p, table: tableOf.get(p) }));
}

function paragraphText(p: XmlElement): string {
  let out = '';
  for (const kid of p.children) {
    if (!('name' in kid)) continue;
    if (kid.name === `${A}r` || kid.name === `${A}fld`) for (const t of childElements(kid, `${A}t`)) out += textContent(t);
    else if (kid.name === `${A}br`) out += '\n';
  }
  return out;
}

function isTitle(shape: XmlElement): boolean {
  const ph = findAll(shape, `${P}ph`)[0];
  const type = ph ? attr(ph, 'type') : undefined;
  return type === 'title' || type === 'ctrTitle';
}

export function chartSummary(chart: XmlElement): string {
  const title = findAll(chart, `${C}title`)[0];
  const titleText = title ? findAll(title, `${A}t`).map(textContent).join('') : '';
  const kind = childElements(findAll(chart, `${C}plotArea`)[0] ?? chart, undefined).find((el) => /Chart$/.test(el.name))?.name.replace(/^c:/, '').replace(/Chart$/, '') ?? 'chart';
  const series = findAll(chart, `${C}ser`).map((ser) => {
    const name = findAll(ser, `${C}tx`).map((tx) => findAll(tx, `${C}v`).map(textContent).join('')).join('') || 'series';
    const cats = findAll(ser, `${C}cat`)[0];
    const catValues = cats ? findAll(cats, `${C}pt`).map((pt) => findAll(pt, `${C}v`).map(textContent).join('')) : [];
    const vals = findAll(ser, `${C}val`)[0];
    const values = vals ? findAll(vals, `${C}pt`).map((pt) => findAll(pt, `${C}v`).map(textContent).join('')) : [];
    return { name, catValues, values };
  });
  const cats = series[0]?.catValues.length ? `categories ${series[0]!.catValues.join(', ')}` : 'no categories';
  const data = series.map((s) => `${s.name}: ${s.values.join(', ') || 'no values'}`).join('; ');
  return `[chart${titleText ? `: ${titleText}` : ''}] ${kind}; ${cats}; ${data}`;
}

export function slideOrder(pkg: OpenedPackage): string[] {
  const pres = pkg.xml('ppt/presentation.xml');
  const rels = relsOf(pkg, 'ppt/presentation.xml');
  const ids = pres ? findAll(pres, `${P}sldId`) : [];
  const ordered = ids.map((el) => rels.get(attr(el, 'r:id') ?? '')?.target ?? '').filter((t) => t && pkg.has(t));
  return ordered.length ? ordered : numberedParts(pkg, /^ppt\/slides\/slide\d+\.xml$/);
}

export function readDeck(pkg: OpenedPackage): { text: string; slides: number } {
  const slides = slideOrder(pkg);
  const lines: string[] = [];
  slides.forEach((path, i) => {
    const slide = pkg.xml(path);
    if (!slide) return;
    const n = i + 1;
    const rels = relsOf(pkg, path);
    // A title placeholder when the deck has one; otherwise the first text on the slide, which is usually the title.
    const titled = findAll(slide, `${P}sp`).filter(isTitle).map((sp) => findAll(sp, `${A}p`).map(paragraphText).join(' ').trim()).find(Boolean);
    const title = titled ?? slideParagraphs(slide).map((para) => paragraphText(para.p).trim()).find(Boolean);
    lines.push(`[s${n}]${title ? ` title: ${title}` : ''}`);
    for (const para of slideParagraphs(slide)) {
      const text = paragraphText(para.p).trim();
      if (!text) continue;
      const where = para.table ? ` table ${para.table.table} r${para.table.row} c${para.table.col}` : '';
      lines.push(`[s${n} p${para.index}${where}] ${text}`);
    }
    for (const frame of findAll(slide, `${P}graphicFrame`)) {
      const chartRef = findAll(frame, `${C}chart`)[0];
      if (chartRef) {
        const rel = rels.get(attr(chartRef, 'r:id') ?? '');
        const part = rel ? pkg.xml(rel.target) : undefined;
        lines.push(`[s${n}] ${part ? chartSummary(part) : '[chart] its data could not be read'}`);
      }
    }
    for (const pic of findAll(slide, `${P}pic`)) {
      const cNvPr = findAll(pic, `${P}cNvPr`)[0];
      const name = cNvPr ? attr(cNvPr, 'name') : undefined;
      const descr = cNvPr ? attr(cNvPr, 'descr') : undefined;
      lines.push(`[s${n}] [picture${name ? `: ${name}` : ''}${descr ? `, ${descr}` : ''}]`);
    }
    const notesRel = [...rels.values()].find((r) => /notesSlide$/.test(r.type));
    const notes = notesRel ? pkg.xml(notesRel.target) : undefined;
    if (notes) {
      const body = findAll(notes, `${P}sp`).find((sp) => {
        const ph = findAll(sp, `${P}ph`)[0];
        return ph && attr(ph, 'type') === 'body';
      });
      const text = body ? findAll(body, `${A}p`).map(paragraphText).join('\n').trim() : '';
      if (text) lines.push(`[s${n} notes] ${text}`);
    }
  });
  return { text: lines.join('\n'), slides: slides.length };
}
