/**
 * Figures in a document that the run was never given: money, percentages, counts, years, clock times, dates and street addresses. The figure
 * reading is the one the boards use (codesign/agent/invented.ts: factsIn), so a figure is read the same way here. A figure is
 * not a finding when the given words hold it in any writing ("$10,000", "10000", "ten thousand"), when it is a sum, difference,
 * product, or simple percentage of given figures, or when a table's own given cells add up to it. Phone numbers, postcodes,
 * "page 3 of 10", list numbers, formulas and any text marked (estimate), (sample) or "to confirm" are not checked. Pure.
 */
import { factsIn } from '../codesign/agent/invented';

/** What the run was given: the person's own words, and everything the run read (files, pages, app data), as text. */
export interface GivenWords {
  all: string;
  person: string;
}

/** A figure in the document that the given words do not hold. `where` is a page ("page 2"), a sheet name, or a table row's label. */
export interface FigureFinding {
  figure: string;
  where: string;
  sentence: string;
}

/** Keys whose text is layout, a path or a setting, never a figure the reader sees. */
const SKIP_KEYS = new Set(['type', 'kind', 'theme', 'path', 'alt', 'id', 'recipe', 'format', 'mime', 'newPage', 'exactPages', 'layout', 'orientation', 'align', 'style', 'color', 'font', 'role', 'src', 'image', 'formula']);
const ESTIMATE = /\((?:estimate|sample)\)|\bto confirm\b/i;
/** A formula: "=B2*1.1" or "SUM(B2:B4)". */
const FORMULA = /^\s*=|\b[A-Z]{2,}\(\s*\$?[A-Z]{0,3}\$?\d/;
/** A phone number: a leading 0, + or bracket, or a 1300/1800 number. Checked for eight digits before it is taken out. */
const PHONE = /\+\d[\d\s()-]{6,}\d|\(0\d[\d\s()-]{5,}\d|\b0\d[\d\s-]{6,}\d|\b1[38]00[\s-]?\d[\d\s-]{4,}\d/g;
const POSTCODE = /\b(?:NSW|VIC|QLD|SA|WA|TAS|NT|ACT)\s+\d{4}\b/g;
const PAGE_OF = /\b(?:page|slide|step|section|part|item|question)\s+\d+\s+of\s+\d+\b/gi;
const LIST_PREFIX = /^\s*\d{1,2}[.)]\s+/;
const ISO_DATE = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g;
const DAY_MONTH_YEAR = /\b(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/g;
const MONTHS = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const MONTH_RANGE = new RegExp(`\\b(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|—|to)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*${MONTHS})`, 'g');
const RANGE_MONTH = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|—|to)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS})\\b`, 'g');
/** "June 1-15" and "1 to 15 June" as two dates each, so the second day is not read as the number minus fifteen. */
const datesApart = (text: string) => text.replace(MONTH_RANGE, '$1 $2 and $1 $3').replace(RANGE_MONTH, '$1 $3 and $2 $3');
const BARE_NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

const UNITS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9 };
const WORD = Object.keys({ ...UNITS, ...SCALES }).join('|');
const NUMBER_WORDS = new RegExp(`\\b(?:(?:${WORD})\\b[\\s-]*(?:and\\s+)?)*(?:${WORD})\\b`, 'gi');

/** Numbers written in words: "ten thousand", "forty", "twenty one". `scaleOnly` keeps those with hundred, thousand, million or billion. */
function wordNumbers(text: string, scaleOnly: boolean): { value: number; shown: string }[] {
  const out: { value: number; shown: string }[] = [];
  for (const m of text.matchAll(NUMBER_WORDS)) {
    const tokens = m[0].toLowerCase().split(/[\s-]+/).filter((t) => t && t !== 'and');
    if (scaleOnly && !tokens.some((t) => t in SCALES)) continue;
    let total = 0;
    let current = 0;
    for (const t of tokens) {
      if (t in UNITS) current += UNITS[t]!;
      else if (t === 'hundred') current = (current || 1) * 100;
      else {
        total += (current || 1) * SCALES[t]!;
        current = 0;
      }
    }
    out.push({ value: total + current, shown: m[0] });
  }
  return out;
}

/** The hours a clock time may be written as: 9 for "9:00 am", 12 for "12:00 pm", 13 for "1:00 pm". */
function hourCandidates(minutes: number): number[] {
  const h = Math.floor(minutes / 60);
  return [h, h % 12, (h % 12) || 12];
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;

/** What the given words hold, as lookups. */
interface Given {
  /** Every value the words give, in any writing: figures, bare numbers, numbers in words, percentages. */
  any: Set<number>;
  pct: Set<number>;
  /** Sums, differences, products and percentages of given values, which a document may show. */
  derived: Set<number>;
  /** Percentages worked out from given values, such as a share or a change. */
  pctDerived: Set<number>;
  dates: Set<string>;
  times: Set<string>;
  hours: Set<number>;
  /** Every word given, in plain small letters, for a street address. */
  words: string;
}

/**
 * How many given numbers are paired up to see what can be worked out from them. A run that read a long file holds thousands:
 * every pair of those takes minutes, and allows nearly any number. The person's words come first, so theirs are kept.
 */
const PAIRED = 160;
const PAIRED_PERCENTAGES = 8;

/** Today, which a letter, an invoice or a report carries without anybody saying so. */
function addToday(g: Given, now: Date): void {
  g.dates.add(`d${now.getMonth() + 1}-${now.getDate()}`);
  g.any.add(now.getFullYear());
}

/** Small letters and single spaces, with the common short street words written out: "12 Ellery St." is "12 ellery street". */
const plainWords = (text: string) => ` ${text.toLowerCase().replace(/\bst\b\.?/g, 'street').replace(/\brd\b\.?/g, 'road').replace(/\bave\b\.?/g, 'avenue').replace(/[^a-z0-9]+/g, ' ').trim()} `;

function givenOf(text: string, now: Date): Given {
  const g: Given = { any: new Set(), pct: new Set(), derived: new Set(), pctDerived: new Set(), dates: new Set(), times: new Set(), hours: new Set(), words: plainWords(text) };
  const clean = datesApart(text.replace(PHONE, ' ').replace(POSTCODE, ' '));
  const facts = factsIn(clean, { plain: true });
  const strongValues = new Set<number>();
  for (const fact of facts) {
    if (fact.kind === 'figure') {
      if (fact.key.endsWith('x')) continue;
      const v = parseFloat(fact.key);
      if (!Number.isFinite(v)) continue;
      g.any.add(v);
      if (fact.key.endsWith('%')) g.pct.add(v);
      else strongValues.add(v);
    } else if (fact.kind === 'date' && fact.key.startsWith('d')) g.dates.add(fact.key);
    else if (fact.kind === 'time') {
      g.times.add(fact.key);
      const minutes = Number(fact.key.slice(1));
      for (const h of hourCandidates(minutes)) g.hours.add(h);
    }
  }
  for (const m of clean.matchAll(ISO_DATE)) {
    g.dates.add(`d${Number(m[2])}-${Number(m[3])}`);
    g.any.add(Number(m[1]));
  }
  for (const m of clean.matchAll(DAY_MONTH_YEAR)) {
    g.dates.add(`d${Number(m[2])}-${Number(m[1])}`);
    const year = Number(m[3]);
    g.any.add(year < 100 ? 2000 + year : year);
  }
  // Bare numbers: those outside the dates and times, so "12 March" gives no 12 o'clock.
  let rest = clean;
  for (const fact of facts) if (fact.kind === 'date' || fact.kind === 'time') rest = rest.replace(fact.shown, ' ');
  rest = rest.replace(ISO_DATE, ' ').replace(DAY_MONTH_YEAR, ' ');
  for (const m of rest.matchAll(BARE_NUMBER)) {
    const v = Number(m[0].replace(/,/g, ''));
    if (!Number.isFinite(v)) continue;
    g.any.add(v);
    strongValues.add(v);
    if (Number.isInteger(v) && v >= 1 && v <= 24) g.hours.add(v);
  }
  for (const w of wordNumbers(clean, false)) g.any.add(w.value);
  // GST is 10 per cent in Australia: a document may work it out when the words say GST.
  if (/\bGST\b/i.test(text)) g.pct.add(10);
  // Percentages are worked out from figures and counts the words give as digits, never from numbers in words ("six-slide").
  const strong = [...strongValues].filter((v) => v > 0 && v < 1e12).slice(0, PAIRED);
  const base = [...g.any].filter((v) => v > 0 && v < 1e12).slice(0, PAIRED);
  const sums: number[] = [];
  const products: number[] = [];
  for (let i = 0; i < base.length; i++) {
    for (let j = i + 1; j < base.length; j++) {
      const a = base[i]!;
      const b = base[j]!;
      sums.push(a + b);
      if (a !== b) sums.push(Math.abs(a - b));
      products.push(round(a * b));
    }
  }
  const basis = [...base, ...sums, ...products];
  for (const v of basis) g.derived.add(round(v));
  for (const p of [...g.pct].slice(0, PAIRED_PERCENTAGES)) {
    for (const a of basis) {
      g.derived.add(round((a * p) / 100));
      g.derived.add(round(a * (1 + p / 100)));
      g.derived.add(round(a * (1 - p / 100)));
    }
  }
  for (const a of strong) {
    for (const b of strong) {
      if (a === b) continue;
      g.pctDerived.add(Math.round((a / b) * 100));
      g.pctDerived.add(Math.round(((a - b) / b) * 100));
      g.pctDerived.add(Math.round((a / (a + b)) * 100));
    }
  }
  // After the pairs, so today's year is not added to anything.
  addToday(g, now);
  return g;
}

/** A table's own given cells added up: each row's, each column's and the whole table's, where two or more are given. */
function tableSums(rows: unknown[], g: Given): Set<number> {
  const grid = rows.map((row) => (Array.isArray(row) ? row.map(cellValue) : []));
  const sums = new Set<number>();
  const add = (values: (number | undefined)[]) => {
    const given = values.filter((v): v is number => v !== undefined && g.any.has(v));
    if (given.length >= 2) sums.add(round(given.reduce((total, v) => total + v, 0)));
  };
  for (const row of grid) add(row);
  const columns = Math.max(0, ...grid.map((row) => row.length));
  for (let c = 0; c < columns; c++) add(grid.map((row) => row[c]));
  add(grid.flat());
  return sums;
}

/** The value a cell holds: a number, or the first figure written in its words (not a percentage). */
function cellValue(cell: unknown): number | undefined {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : undefined;
  if (typeof cell !== 'string') return undefined;
  const fact = factsIn(cell.replace(PHONE, ' '), { plain: true }).find((f) => f.kind === 'figure' && !f.key.endsWith('%'));
  return fact ? parseFloat(fact.key) : undefined;
}

interface Scope {
  where: string;
  /** The row's label, shown in brackets after the figure. */
  label?: string;
  /** The numbers of the lists on this page: "3 next steps" with three items is not a figure. */
  lists: Set<number>;
  /** The table's given sums. */
  extra: Set<number>;
  /** Inside a page chart's series, whose values are drawn. */
  series?: boolean;
}

/** The lengths of the lists (items) and tables (rows) on a page, so a number that counts them is left alone. */
function listsOf(node: unknown, acc = new Set<number>()): Set<number> {
  if (Array.isArray(node)) {
    for (const item of node) listsOf(item, acc);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if ((key === 'items' || key === 'rows') && Array.isArray(value)) acc.add(value.length);
      listsOf(value, acc);
    }
  }
  return acc;
}

/** Every figure in a document that `given` does not hold, in document order. `firstPage` numbers a single replaced page. */
export function figuresNotGiven(document: unknown, given: string, opts: { firstPage?: number; now?: Date } = {}): FigureFinding[] {
  const out: FigureFinding[] = [];
  if (!document || typeof document !== 'object') return out;
  const g = givenOf(given, opts.now ?? new Date());
  const seen = new Set<string>();
  const found = (figure: string, scope: Scope, sentence: string) => {
    const where = scope.label ?? scope.where;
    const shown = figure.replace(/\.$/, '');
    if (seen.has(`${shown}|${where}`)) return;
    seen.add(`${shown}|${where}`);
    out.push({ figure: shown, where, sentence: sentence.trim().slice(0, 160) });
  };
  const allowedValue = (v: number, scope: Scope) => g.any.has(v) || g.derived.has(v) || scope.extra.has(v);

  const checkText = (raw: string, scope: Scope) => {
    if (ESTIMATE.test(raw) || FORMULA.test(raw)) return;
    let clean = datesApart(raw.replace(PHONE, ' ').replace(POSTCODE, ' ').replace(PAGE_OF, ' ').replace(LIST_PREFIX, ''));
    const lead = /^(\d+)\s+/.exec(clean);
    if (lead && scope.lists.has(Number(lead[1]))) clean = clean.slice(lead[0].length);
    for (const fact of factsIn(clean, { plain: true })) {
      if (fact.kind === 'date') {
        if (fact.key.startsWith('d') && !g.dates.has(fact.key)) found(fact.shown, scope, clean);
      } else if (fact.kind === 'time') {
        const minutes = Number(fact.key.slice(1));
        if (!g.times.has(fact.key) && !hourCandidates(minutes).some((h) => g.hours.has(h))) found(fact.shown, scope, clean);
      } else if (fact.kind === 'address') {
        // A flyer sent people to a house number nobody gave (31 Dec 2026).
        if (!g.words.includes(plainWords(fact.shown))) found(fact.shown.trim(), scope, clean);
      } else if (fact.kind === 'figure') {
        if (fact.key.endsWith('x')) continue;
        const v = parseFloat(fact.key);
        if (!Number.isFinite(v)) continue;
        const ok = fact.key.endsWith('%') ? g.pct.has(v) || g.any.has(v) || g.pctDerived.has(v) || allowedValue(v, scope) : allowedValue(v, scope);
        if (!ok) found(fact.shown, scope, clean);
      }
    }
    for (const w of wordNumbers(clean, true)) if (!allowedValue(w.value, scope)) found(w.shown, scope, clean);
  };

  const walk = (node: unknown, key: string, scope: Scope): void => {
    if (SKIP_KEYS.has(key)) return;
    if (typeof node === 'string') return checkText(node, scope);
    if (typeof node === 'number') {
      // Only a table cell and a chart's values are numbers the reader sees. The rest are settings: a heading's level, a width,
      // the columns a sheet's chart reads. A heading of level 2 was called an invented "2" (31 Dec 2026).
      const drawn = key === 'cell' || (key === 'values' && scope.series === true);
      if (drawn && Number.isFinite(node) && !allowedValue(node, scope)) found(String(node), scope, String(node));
      return;
    }
    if (Array.isArray(node)) {
      if (key !== 'rows') {
        for (const item of node) walk(item, key, scope);
        return;
      }
      const extra = new Set([...scope.extra, ...tableSums(node, g)]);
      for (const row of node) {
        if (!Array.isArray(row)) continue;
        const label = typeof row[0] === 'string' ? row[0].trim() : undefined;
        // A row named "Soil (estimate)" says it of every figure in it.
        if (label && ESTIMATE.test(label)) continue;
        row.forEach((cell, index) => walk(cell, 'cell', { ...scope, extra, label: index === 0 || !label ? undefined : label }));
      }
      return;
    }
    if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) walk(v, k, key === 'series' ? { ...scope, series: true } : scope);
  };

  for (const [key, value] of Object.entries(document as Record<string, unknown>)) {
    if (key === 'pages' && Array.isArray(value)) {
      value.forEach((page, index) => walk(page, 'page', { where: `page ${opts.firstPage ?? index + 1}`, lists: listsOf(page), extra: new Set() }));
    } else if (key === 'sheets' && Array.isArray(value)) {
      value.forEach((sheet, index) => {
        const name = typeof (sheet as { name?: unknown })?.name === 'string' ? String((sheet as { name: string }).name) : `sheet ${index + 1}`;
        walk(sheet, 'sheet', { where: name, lists: listsOf(sheet), extra: new Set() });
      });
    } else {
      walk(value, key, { where: key === 'title' ? 'the title' : 'the document', lists: new Set(), extra: new Set() });
    }
  }
  return out;
}
