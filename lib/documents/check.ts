/**
 * Checks run in code before a file is handed over. Each finding names the page or sheet and the element, so the agent
 * can fix exactly that. Thresholds: contrast 4.5:1 for text, smallest text from the theme (never under 10 pt).
 */
import type { DocumentModel, Block, Cell, SlideLayout } from './model';
import { formulaProblem } from './model';
import { pageBoxes, boxProblems, SLIDE_H, SLIDE_W } from './layout';
import { fitPoster, FLYER_PAPER, POSTER_FLOOR_PT } from './posterFit';
import { posterDrawnByCodesign } from './codesignSlides';
import { themeFor, type Theme } from './themes';

export interface Finding {
  check: 'contrast' | 'min-size' | 'overflow' | 'outside' | 'overlap' | 'placeholder' | 'empty-page' | 'formula' | 'chart-data' | 'empty-title' | 'title-claim' | 'repeated-title' | 'title-wrap' | 'figures-in-text' | 'figure-mismatch' | 'poster-fit';
  where: string;
  detail: string;
}

export interface CheckReport {
  ok: boolean;
  findings: Finding[];
  /** The numbers the checks used, so a person can see what passed. */
  numbers: { minFontPt: number; worstContrast: number; pages: number; formulas: number; charts: number };
}

/** Findings that are reported to the agent to act on, but do not stop a file from being written. */
/** Says when a sum adds up cells that hold words: the total shows 0, and nothing in the file says why. Row 1 of the sheet is the header. */
function wordsAddedUp(formula: string, rows: readonly (readonly Cell[])[]): string | undefined {
  const m = /^=?(?:SUM|AVERAGE)\(([A-Z])(\d+):\1(\d+)\)$/i.exec(formula.trim());
  if (!m) return undefined;
  const column = m[1]!.toUpperCase().charCodeAt(0) - 65;
  const cells = rows.slice(Math.max(0, Number(m[2]) - 2), Number(m[3]) - 1).map((row) => row[column]);
  const word = cells.find((cell): cell is string => typeof cell === 'string' && cell.trim() !== '');
  return word === undefined ? undefined : `${formula} adds up cells that hold words ("${word.slice(0, 20)}"), so its total leaves them out: write amounts as numbers`;
}

export const NON_BLOCKING: Finding['check'][] = ['title-claim', 'repeated-title', 'title-wrap', 'figures-in-text', 'figure-mismatch'];

const RISE = /\b(rises?|rising|rose|grew|grows?|growth|increases?|increasing)\b/i;
const FALL = /\b(falls?|falling|fell|drops?|dropped|declines?|declining|decreases?|decreasing)\b/i;
const HIGHEST = /\b(highest|peaks?|peaking|most|top)\b/i;
const LOWEST = /\b(lowest|least|bottom|lows?)\b/i;
const DOUBLE = /\b(doubles?|doubled|doubling)\b/i;
const HALF = /\b(halves?|halved|halving)\b/i;

/**
 * A title that claims a rise, a fall, a highest or lowest category, a double or a half is tested against the data of
 * its one series. Returns the problem, or undefined when the claim holds or there is no claim to test.
 */
export function titleClaim(title: string, values: number[], categories: string[] = []): string | undefined {
  if (values.length < 2) return undefined;
  const first = values[0] ?? 0;
  const last = values[values.length - 1] ?? 0;
  if (RISE.test(title) && last < first) return `the title says it rises, but the last value (${last}) is below the first (${first})`;
  if (FALL.test(title) && last > first) return `the title says it falls, but the last value (${last}) is above the first (${first})`;
  // A highest or lowest claim is tested only where the title names the category it is about.
  const named = categories.findIndex((c) => c.length > 0 && new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(title));
  if (named >= 0) {
    const max = values.indexOf(Math.max(...values));
    const min = values.indexOf(Math.min(...values));
    if (HIGHEST.test(title) && max !== named) return `the title names ${categories[named]} as the highest, but the highest is ${categories[max]}`;
    if (LOWEST.test(title) && min !== named) return `the title names ${categories[named]} as the lowest, but the lowest is ${categories[min]}`;
  }
  if (first !== 0) {
    const ratio = last / first;
    if (DOUBLE.test(title) && (ratio < 1.8 || ratio > 2.2)) return `the title says double, but the last value is ${ratio.toFixed(2)} times the first`;
    if (HALF.test(title) && (ratio < 0.4 || ratio > 0.6)) return `the title says half, but the last value is ${ratio.toFixed(2)} times the first`;
  }
  return undefined;
}

/**
 * Average width of a title character in em. The layout estimates 0.6; a drawn bold deck title (LibreOffice, Arial-like)
 * measured about 0.46, so a deck title is checked at that.
 */
export const DECK_TITLE_EM = 0.46;

/**
 * True when a title, wrapped greedily to a box of the given width and size, ends on a line of one word. Lines hold
 * `em` em per character (0.6 unless the caller measured a face).
 */
export function oneWordLastLine(title: string, widthIn: number, sizePt: number, em = 0.6): boolean {
  const perLine = Math.max(1, Math.floor((widthIn * 72) / (sizePt * em)));
  const lines: string[][] = [];
  let line: string[] = [];
  for (const word of title.split(/\s+/).filter(Boolean)) {
    const candidate = [...line, word].join(' ');
    if (candidate.length > perLine && line.length > 0) {
      lines.push(line);
      line = [word];
    } else {
      line = [...line, word];
    }
  }
  if (line.length) lines.push(line);
  return lines.length > 1 && lines[lines.length - 1]!.length === 1;
}

// Words, bracketed or angled placeholders, and a date or number left as XX: none may reach a person.
const PLACEHOLDER = /\b(lorem ipsum|click to add|add text here|xxx+|todo|tbd|placeholder)\b|\[(?:[^\]]{0,40})\]|<(?:your|insert|name|company)[^>]*>|\bXX\b/i;

function channel(c: number): number {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio between two hex colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The theme's text pairs must each reach 4.5:1. Checked once per theme; a failing theme is a bug in the theme. */
export function themeContrast(theme: Theme): { pair: string; ratio: number }[] {
  const c = theme.colors;
  return [
    { pair: 'ink on page', ratio: contrastRatio(c.ink, c.page) },
    { pair: 'muted on page', ratio: contrastRatio(c.muted, c.page) },
    { pair: 'onAccent on accent', ratio: contrastRatio(c.onAccent, c.accent) },
    { pair: 'ink on surface', ratio: contrastRatio(c.ink, c.surface) },
  ];
}

function blockStrings(block: Block): string[] {
  switch (block.type) {
    case 'heading':
    case 'text':
    case 'quote':
      return [block.text];
    case 'bullets':
      return block.items;
    case 'table':
      return [...block.header, ...block.rows.flatMap((r) => r.map(String))];
    case 'chart':
      return [block.title ?? '', ...block.categories, ...block.series.map((s) => s.name)];
    case 'stat':
      return [block.value, block.label];
    case 'image':
      return [block.alt];
    case 'columns':
      return block.cells.flat().flatMap(blockStrings);
  }
}

/** A total said in a paragraph ("total ... $10,600") must be one the document's tables give: a row value or a column sum. */
function figureMismatchFindings(doc: DocumentModel): Finding[] {
  const tables: number[][] = [];
  const sumList: number[] = [];
  const texts: { where: string; text: string }[] = [];
  (doc.pages ?? []).forEach((page, i) => {
    for (const b of page.blocks as { type: string; text?: string; header?: string[]; rows?: (string | number)[][] }[]) {
      if (b.type === 'table' && b.rows) {
        const cols = (b.rows[0] ?? []).length;
        const values = b.rows.map((r) => r.map((c) => Number(String(c).replace(/[$,%\s]/g, ''))));
        tables.push(...Array.from({ length: cols }, (_, c) => values.map((r) => r[c]).filter((v): v is number => v !== undefined && Number.isFinite(v))));
        const sums = Array.from({ length: cols }, (_, c) => values.reduce((sum, r) => sum + (r[c] !== undefined && Number.isFinite(r[c]) ? r[c] : 0), 0));
        tables.push(sums.filter((x) => x > 0));
        sumList.push(...sums.filter((x) => x > 0));
      }
      if (b.type === 'text' && typeof b.text === 'string') texts.push({ where: `page ${i + 1}`, text: b.text });
    }
  });
  if (tables.length === 0) return [];
  const known = new Set(tables.flat().map((v) => Math.round(v * 100)));
  const out: Finding[] = [];
  for (const { where, text } of texts) {
    for (const m of text.matchAll(/total[^$\d]{0,40}\$?([\d,]+(?:\.\d+)?)/gi)) {
      const value = Number(m[1]!.replace(/,/g, ''));
      if (Number.isFinite(value) && value > 0 && !known.has(Math.round(value * 100))) {
        out.push({ check: 'figure-mismatch', where, detail: `the text says the total is ${m[1]}, but the table column totals are ${[...new Set(sumList)].map((x) => x.toLocaleString('en-AU')).join(', ')}; check both agree` });
      }
    }
  }
  return out;
}

export function checkDocument(doc: DocumentModel): CheckReport {
  const theme = themeFor(doc.theme);
  const findings: Finding[] = [];
  let worst = Infinity;
  for (const pair of themeContrast(theme)) {
    worst = Math.min(worst, pair.ratio);
    if (pair.ratio < 4.5) findings.push({ check: 'contrast', where: `theme ${theme.name}`, detail: `${pair.pair} is ${pair.ratio.toFixed(2)}:1, needs 4.5:1` });
  }
  const numbers = { minFontPt: Math.min(theme.scale.min, theme.scale.caption), worstContrast: worst, pages: 0, formulas: 0, charts: 0 };

  if (doc.kind === 'sheet') {
    doc.sheets?.forEach((sheet) => {
      sheet.rows.forEach((row, r) =>
        row.forEach((cell, c) => {
          if (typeof cell === 'object') {
            numbers.formulas++;
            const problem = formulaProblem(cell.formula);
            if (problem) findings.push({ check: 'formula', where: `${sheet.name} R${r + 1}C${c + 1}`, detail: problem });
            const words = wordsAddedUp(cell.formula, sheet.rows);
            if (words) findings.push({ check: 'formula', where: `${sheet.name} R${r + 1}C${c + 1}`, detail: words });
          } else if (typeof cell === 'string' && PLACEHOLDER.test(cell))
            findings.push({ check: 'placeholder', where: `${sheet.name} R${r + 1}C${c + 1}`, detail: 'sample or placeholder words' });
        }),
      );
    });
    return { ok: findings.every((f) => NON_BLOCKING.includes(f.check)), findings, numbers };
  }

  const usedLayouts: SlideLayout[] = [];
  (doc.pages ?? []).forEach((page, i) => {
    numbers.pages++;
    const where = `page ${i + 1}`;
    if (page.blocks.length === 0) findings.push({ check: 'empty-page', where, detail: 'no content' });
    if (page.title === '') findings.push({ check: 'empty-title', where, detail: 'title is empty' });
    page.blocks.forEach((b) => {
      if (b.type === 'chart') numbers.charts++;
      for (const s of blockStrings(b)) {
        if (PLACEHOLDER.test(s)) findings.push({ check: 'placeholder', where, detail: `sample or placeholder words: "${s.slice(0, 40)}"` });
        // Figures read best in a table, a number row or a chart; a paragraph with four or more is hard to check.
        const figures = (s.match(/\$?\d[\d,.]*%?/g) ?? []).length;
        if (figures >= 4) findings.push({ check: 'figures-in-text', where, detail: `this paragraph holds ${figures} figures: put them in a table, a number row or a chart` });
      }
    });
    // A deck's cover may carry the deck title; any other page that repeats it is reported.
    if (doc.title && page.title === doc.title && !(doc.kind === 'deck' && i === 0)) findings.push({ check: 'repeated-title', where, detail: 'the title repeats the document title' });
    // A title ending on one word reads as a widow: advice, with the width of a content line on a 13.3 in slide or a 6.9 in page.
    if (page.title && (doc.kind === 'deck' ? oneWordLastLine(page.title, 13.333 - 2 * theme.margin, theme.scale.title, DECK_TITLE_EM) : oneWordLastLine(page.title, 6.9, theme.scale.title)))
      findings.push({ check: 'title-wrap', where, detail: 'the title ends on one word on its last line; shorten or lengthen it' });
    const chart = page.blocks.find((b) => b.type === 'chart');
    if (chart && chart.type === 'chart' && chart.series.length === 1 && page.title) {
      const claim = titleClaim(page.title, chart.series[0]!.values, chart.categories);
      if (claim) findings.push({ check: 'title-claim', where, detail: claim });
    }
    // A flyer that Codesign's layouts draw with every line is judged by the drawn file, not by the plain writer's boxes: only the plain writer's boxes are checked here.
    if (doc.kind === 'poster' && !posterDrawnByCodesign(doc)) {
      // A poster without a paper size is fitted on A4 portrait. Text that cannot fit at the floor is named, with the words to cut.
      const fit = fitPoster(page, theme, doc.poster ?? FLYER_PAPER);
      if (!fit.fits && fit.over) findings.push({ check: 'poster-fit', where, detail: `the content is taller than the page even with smaller gaps, smaller text (floor ${POSTER_FLOOR_PT} pt on A4) and two columns: shorten "${fit.over.text}..." by about ${fit.over.words} words` });
      const bad = fit.boxes.filter((b) => b.role !== 'panel' && b.size > 0 && b.size < theme.scale.min);
      if (bad.length) findings.push({ check: 'min-size', where, detail: `text under ${theme.scale.min} pt` });
      const left = fit.boxes.filter((b) => b.role !== 'panel' && b.x < theme.margin * 0.5 - 1e-6);
      if (left.length) findings.push({ check: 'outside', where, detail: 'text starts outside the left margin' });
    }
    if (doc.kind === 'deck') {
      const { boxes, layout } = pageBoxes(page, i, theme, SLIDE_W, SLIDE_H, usedLayouts);
      usedLayouts.push(layout);
      for (const p of boxProblems(boxes, SLIDE_W, SLIDE_H)) {
        const check = p.kind === 'outside' ? 'outside' : p.kind === 'overflow' ? 'overflow' : 'overlap';
        findings.push({ check, where, detail: p.detail });
      }
      const sizes = boxes.filter((b) => b.role !== 'panel' && b.role !== 'step').map((b) => b.size);
      if (sizes.some((s) => s < theme.scale.min)) findings.push({ check: 'min-size', where, detail: `text under ${theme.scale.min} pt` });
    }
  });
  findings.push(...figureMismatchFindings(doc));
  return { ok: findings.every((f) => NON_BLOCKING.includes(f.check)), findings, numbers };
}
