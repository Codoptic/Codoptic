/**
 * Invented facts: figures, dates, times, email and web addresses, street addresses, quotations, people's names and source lines
 * on the boards that the person's words do not contain. Each one is a sample. It is marked on its element (data-sample) and
 * named in the reply. Derived forms of a given fact are not samples: "+6%" from "up 6%", "Fri 12 June" from "Friday 12 June",
 * "$2.4m" from "2.4 million". Counts such as 01, 02 and page numbers are not facts. Pure.
 */
import type { Design, DesignElement } from '../types';
import { directTextOf, walkVisible } from '../checks/context';
import { CLAIM_RULES } from './claims';

export type FactKind = 'figure' | 'date' | 'time' | 'email' | 'web' | 'address' | 'quote' | 'name' | 'source' | 'claim';

export interface Fact {
  kind: FactKind;
  /** What the person reads on the board, or a plain name for it ("the source line"). */
  shown: string;
  /** Canonical key for the figure-like kinds: derived forms share one key. */
  key: string;
  /** Normalised text, for the kinds that must appear as written (quotes, names, source lines). */
  norm: string;
}

export interface Sample {
  boardId: string;
  boardName: string;
  elementId: string;
  /** True when the element already carries data-sample. */
  marked: boolean;
  facts: Fact[];
}

const MONTH = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DAY_FIRST = new RegExp(`(?<!\\w)(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}\\b`, 'g');
const MONTH_FIRST = new RegExp(`(?<!\\w)${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\w)`, 'g');
const TIME = /(?<![\w:])(\d{1,2})(?::(\d{2}))?\s?([AaPp])\.?[Mm]\b\.?/g;
/** A day of the week. Alone it is a deadline or a date the words must give; beside a date, the date is the fact. */
const WEEKDAY = /(?<!\w)(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)(?!\w)/gi;
/** "by tomorrow", "before today": a deadline the words must give. */
const DEADLINE = /(?<!\w)(by|before|until|due)\s+(today|tomorrow|tonight)(?!\w)/gi;
/** What a number counts, when it stands beside its number in another element: "5 days", "100% insured". */
const COUNT_UNIT = /^(?:%|per cent|percent|(?:days?|weeks?|months?|years?|hours?|minutes?|nights?|people|guests|spots?|seats?|places?|times?|customers?|clients?|members?|stores?|locations?|growers?|farms?)(?!\w))/i;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const WEB = /(?<![\w@.])(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com\.au|com|net|org|io|co|au|nz|dev|app|example|test))(?![\w-])(?:\/\S*)?/gi;
// On one line, and never the minutes of a time: "9:00 AM" above "Ellery Street" is not an address.
const ADDRESS = /(?<!:)\b\d{1,5}[A-Za-z]?[^\S\n]+(?:[A-Z][\w'’-]*[^\S\n]+){1,3}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Close|Court|Ct|Place|Pl|Way|Terrace|Parade|Highway|Hwy|Crescent|Cres)\b/g;
const QUOTE = /[“"]([^“”"]{12,})[”"]/g;
const NAME = /\b([A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+){1,2})\b/g;
/** A name after an em dash, as in a sign-off: "— Dana Okafor, Owner". */
const DASH_NAME = /—\s*([A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+){1,2})/g;
const FIGURE = /(?<![\w.,/])([+\-−]?)((?:A\$|AU\$|US\$|NZ\$|\$|£|€)?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(%|\s?(?:per cent|percent)\b|\s?(?:million|billion|thousand)\b|(?:bn|m|k)\b|\s?x\b)?/gi;
/** An element named like a name field: its capitalised pairs of words are names. */
const NAME_CUE = /\b(name|author|speaker|signed|signature|attribution|cite|credit|byline|recipient|founder)\b/i;
const SOURCE = /(^|\b)(sources?|field data|surveys?|studies|study|data from|according to)\b/i;
const EXEMPT_BEFORE = /(step|page|pg|part|no|number|slide|item|question|q|week|day|chapter|section|#)\.?\s*$/i;
/**
 * The role of a slot, from its name (the layout names each text element after its slot). Whatever fills a slot of a role is a
 * fact of that role, however it is written, so it is a sample unless the person's words hold it.
 */
export type SlotRole = 'person' | 'role' | 'quote' | 'price' | 'date' | 'time' | 'contact';
const SLOT_ROLES: Array<[SlotRole, RegExp]> = [
  ['quote', /(^|_)(quote|testimonial)(_|$)/i],
  ['person', /(^|_)(name|person|speaker|author|owner|founder|presenter|host|guest|member|customer|client|signed|who)(_|\d|$)/i],
  ['role', /(^|_)(role|position|job|designation|jobtitle)(_|\d|$)/i],
  ['price', /(^|_)(price|cost|fare|fee|rate|amount|total)(_|\d|$)/i],
  ['date', /(^|_)(date|deadline)(_|\d|$)/i],
  ['time', /(^|_)(time|start|end|hours)(_|\d|$)/i],
  ['contact', /(^|_)(contact|email|phone|website|url|address)(_|\d|$)/i],
];
/** The visible placeholders a board may keep: a name or role the person did not give is written as one of these. */
const PLACEHOLDER = /^(name|role|title|date|time|price|contact|\$0|0:00|00:00)$/i;

export function slotRoleOf(name: string | undefined): SlotRole | undefined {
  if (!name) return undefined;
  return SLOT_ROLES.find(([, re]) => re.test(name))?.[0];
}

const ROLE_FACT: Record<SlotRole, FactKind> = { person: 'name', role: 'name', quote: 'quote', price: 'figure', date: 'date', time: 'time', contact: 'web' };

/** A fact for the whole words of a slot of a role, when the given words do not hold them. Placeholders are not facts. */
export function slotFactIn(text: string, name: string | undefined): Fact[] {
  const role = slotRoleOf(name);
  const shown = text.trim();
  if (!role || !shown || PLACEHOLDER.test(shown)) return [];
  return [{ kind: ROLE_FACT[role], shown, key: '', norm: norm(shown) }];
}

/** The role fact for a slot's words, unless the person gave them whole, or gave every figure in them. */
function roleSampleIn(text: string, name: string | undefined, given: { keys: Set<string>; text: string }): Fact[] {
  if (given.text.includes(norm(text.trim()))) return [];
  const figures = factsIn(text, { plain: true });
  if (figures.length > 0 && figures.every((f) => isGiven(f, given))) return [];
  return slotFactIn(text, name);
}

/** An element named like a counter is an index, not a fact. */
const EXEMPT_ELEMENT = /page|folio|index|counter|step|num/i;
const MONTH_INDEX: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** Text for comparison: lower case, straight quotes and apostrophes, single spaces. */
export function norm(text: string): string {
  return text.toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim();
}

function blank(text: string, m: RegExpMatchArray): string {
  return text.slice(0, m.index) + ' '.repeat(m[0].length) + text.slice((m.index ?? 0) + m[0].length);
}

interface FactOpts {
  /** The element's own name: a name cue makes its capitalised pairs names, a counter name holds no figures. */
  name?: string;
  /** Words to name a quotation by, such as the element and board names: "the customer quotation". */
  label?: string;
  /** The whole text is a quotation (a blockquote). */
  quote?: boolean;
  /** Only figure-like facts. Used for the given words, where quotes and names are text to match, not facts to check. */
  plain?: boolean;
}

/** Every fact in one piece of words. Matched spans are blanked as they are taken, so one span is one fact. */
export function factsIn(text: string, opts: FactOpts = {}): Fact[] {
  const out: Fact[] = [];
  if (opts.quote && !opts.plain && norm(text).length >= 8) return [{ kind: 'quote', shown: quoteLabel(opts), key: '', norm: norm(text) }];
  let rest = text;
  const take = (re: RegExp, make: (m: RegExpMatchArray) => Fact | undefined) => {
    for (const m of [...rest.matchAll(re)]) {
      const fact = make(m);
      if (fact) out.push(fact);
      rest = blank(rest, m);
    }
  };
  if (!opts.plain) {
    take(QUOTE, (m) => ({ kind: 'quote', shown: quoteLabel(opts), key: '', norm: norm(m[1]!) }));
  }
  take(EMAIL, (m) => ({ kind: 'email', shown: m[0], key: `@${m[0].toLowerCase()}`, norm: norm(m[0]) }));
  take(WEB, (m) => ({ kind: 'web', shown: m[0].trim(), key: `web:${m[1]!.toLowerCase()}`, norm: norm(m[0]) }));
  take(ADDRESS, (m) => ({ kind: 'address', shown: m[0], key: `addr:${norm(m[0])}`, norm: norm(m[0]) }));
  take(DAY_FIRST, (m) => ({ kind: 'date', shown: m[0], key: `d${MONTH_INDEX[m[2]!.slice(0, 3).toLowerCase()]}-${Number(m[1])}`, norm: norm(m[0]) }));
  take(MONTH_FIRST, (m) => ({ kind: 'date', shown: m[0], key: `d${MONTH_INDEX[m[1]!.slice(0, 3).toLowerCase()]}-${Number(m[2])}`, norm: norm(m[0]) }));
  take(DEADLINE, (m) => ({ kind: 'date', shown: m[0], key: `dl:${m[2]!.toLowerCase()}`, norm: norm(m[0]) }));
  if (!out.some((f) => f.kind === 'date')) take(WEEKDAY, (m) => ({ kind: 'date', shown: m[0], key: `wd:${m[1]!.toLowerCase()}`, norm: norm(m[0]) }));
  take(TIME, (m) => {
    const minutes = ((Number(m[1]) % 12) + (/p/i.test(m[3]!) ? 12 : 0)) * 60 + Number(m[2] ?? 0);
    return { kind: 'time', shown: m[0].trim(), key: `t${minutes}`, norm: norm(m[0]) };
  });
  if (!opts.plain) {
    take(DASH_NAME, (m) => ({ kind: 'name', shown: m[1]!, key: '', norm: norm(m[1]!) }));
    if (NAME_CUE.test(opts.name ?? '')) take(NAME, (m) => ({ kind: 'name', shown: m[1]!, key: '', norm: norm(m[1]!) }));
    if (SOURCE.test(rest) && text.trim().length <= 160) out.push({ kind: 'source', shown: 'the source line', key: '', norm: norm(text) });
  }
  if (!opts.plain) for (const re of CLAIM_RULES) take(re, (m) => ({ kind: 'claim', shown: m[0].trim(), key: '', norm: norm(m[0]) }));
  if (EXEMPT_ELEMENT.test(opts.name ?? '')) return out;
  take(FIGURE, (m) => figure(m, rest, text));
  return out;
}

function quoteLabel(opts: FactOpts): string {
  return /customer|client|testimonial/i.test(opts.label ?? '') ? 'the customer quotation' : 'the quotation';
}

/** A figure with its unit, or a bare count. Leading zeros, this year, ordinals and index numbers are not facts. */
function figure(m: RegExpMatchArray, rest: string, whole: string): Fact | undefined {
  const index = m.index ?? 0;
  const before = rest.slice(Math.max(0, index - 12), index);
  if (EXEMPT_BEFORE.test(before)) return undefined;
  if (/^(st|nd|rd|th)\b/i.test(rest.slice(index + m[0].length, index + m[0].length + 3))) return undefined;
  const digits = m[3]!;
  const dec = m[4] ?? '';
  const unit = (m[5] ?? '').trim().toLowerCase();
  const currency = (m[2] ?? '') !== '';
  const bare = !currency && unit === '' && dec === '';
  if (bare && digits.length > 1 && digits.startsWith('0')) return undefined;
  // The year now is on every footer. Another year is a date the words must give: a cover said "Seed Round 2024" of nothing.
  if (bare && /^(19|20)\d\d$/.test(digits) && (Number(digits) === new Date().getFullYear() || /©\s*$|copyright\s*$/i.test(before))) return undefined;
  if (bare && digits.length === 1 && whole.trim() === digits) return undefined;
  let mult = 1;
  if (/billion|bn/.test(unit)) mult = 1e9;
  else if (/million|^m$/.test(unit)) mult = 1e6;
  else if (/thousand|^k$/.test(unit)) mult = 1e3;
  const value = Number(`${digits.replace(/,/g, '')}${dec}`) * mult;
  const pct = unit.startsWith('%') || /per cent|percent/.test(unit);
  const suffix = unit === 'x' ? 'x' : pct ? '%' : '';
  return { kind: 'figure', shown: m[0].trim(), key: `${Math.round(value * 1e6) / 1e6}${suffix}`, norm: norm(m[0]) };
}

/** What the given words hold: keys for the figure-like kinds, and their text for the kinds that must appear as written. */
export function givenSet(given: string): { keys: Set<string>; text: string } {
  const keys = new Set(factsIn(given, { plain: true }).map((f) => f.key).filter((k) => k !== ''));
  // A weekday the words give counts, even beside a date the words also give.
  for (const m of given.matchAll(WEEKDAY)) keys.add(`wd:${m[1]!.toLowerCase()}`);
  return { keys, text: norm(given) };
}

/** A bare number in its own element, read with the unit that follows it in the parent: "5" then " days a week" is 5 days. */
export function loneCountIn(el: DesignElement, parent: DesignElement | undefined): Fact | undefined {
  const own = directTextOf(el).trim();
  if (!parent || !/^\d{1,2}$/.test(own) || EXEMPT_ELEMENT.test(el.name ?? '')) return undefined;
  const after = directTextOf(parent).trim();
  const unit = COUNT_UNIT.exec(after)?.[0];
  if (!unit) return undefined;
  const pct = unit.startsWith('%') || /per cent|percent/i.test(unit);
  return { kind: 'figure', shown: pct ? `${own}%` : `${own} ${unit}`, key: pct ? `${Number(own)}%` : `${Number(own)}`, norm: norm(`${own} ${unit}`) };
}

const CHART = /(^|[-_\s])chart([-_\s]|$)/i;

/** A single digit written on a chart is a value, not a step number: a chart grew from 2 to 14 farms, and only the 14 was given. */
export function chartDigitIn(el: DesignElement, ancestors: readonly DesignElement[]): Fact | undefined {
  const own = directTextOf(el).trim();
  if (!/^\d$/.test(own) || ![el, ...ancestors].some((e) => CHART.test(e.id) || CHART.test(e.name ?? ''))) return undefined;
  return { kind: 'figure', shown: own, key: own, norm: own };
}

export function isGiven(fact: Fact, given: { keys: Set<string>; text: string }): boolean {
  if (fact.kind === 'quote' || fact.kind === 'name' || fact.kind === 'source' || fact.kind === 'claim') return given.text.includes(fact.norm);
  return given.keys.has(fact.key);
}

/**
 * Every sample on the design: facts that the given words do not hold, per element, in board order. `claims` are the words the
 * claim check found (claim-check.ts); each is a sample on the element that still says it.
 */
export function inventedFacts(design: Design, given: string, claims: readonly string[] = []): Sample[] {
  const set = givenSet(given);
  const out: Sample[] = [];
  for (const board of design.boards) {
    const said = [...walkVisible(board.root)].map((visit) => ({ el: visit.el, text: norm(directTextOf(visit.el)) }));
    for (const visit of walkVisible(board.root)) {
      const text = directTextOf(visit.el);
      if (!text) continue;
      // A name left to fill in is not a made-up fact, and the person is still told about it.
      if (/^person_\d+_name$/.test(visit.el.name ?? '') && PLACEHOLDER.test(text.trim())) {
        out.push({ boardId: board.id, boardName: board.name, elementId: visit.el.id, marked: visit.el.attrs?.['data-sample'] !== undefined, facts: [{ kind: 'name', shown: 'the names to fill in', key: '', norm: norm(text) }] });
        continue;
      }
      // Set as a quotation, but not one: a call to action, or a line pulled from this board's own words.
      const pulled = norm(text).replace(/[.!…]+$/, '');
      const quoted = visit.el.tag === 'blockquote' && !/^(action|cta|button|title|headline)$/i.test(visit.el.name ?? '') && !said.some((other) => other.el !== visit.el && other.text.includes(pulled));
      const label = `${visit.el.name ?? ''} ${board.name}`;
      // A slot of a role: its whole words must be given, or each figure in them. Otherwise its words are a sample.
      const lone = loneCountIn(visit.el, visit.ancestors[visit.ancestors.length - 1]) ?? chartDigitIn(visit.el, visit.ancestors);
      const facts = [
        ...factsIn(text, { name: visit.el.name, label, quote: quoted }).filter((f) => !isGiven(f, set)),
        ...roleSampleIn(text, visit.el.name, set),
        ...(lone && !isGiven(lone, set) ? [lone] : []),
      ];
      const own = norm(text);
      for (const claim of claims) if (own.includes(norm(claim)) && !facts.some((f) => norm(claim).includes(f.norm) || f.norm.includes(norm(claim)))) facts.push({ kind: 'claim', shown: claim, key: '', norm: norm(claim) });
      if (facts.length === 0) continue;
      out.push({ boardId: board.id, boardName: board.name, elementId: visit.el.id, marked: visit.el.attrs?.['data-sample'] !== undefined, facts });
    }
  }
  return out;
}

/** "a", "a and b", "a, b and c". */
export function plainList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** From this many samples on one board, the reply names the group ("all six prices") rather than every value. */
const GROUP_AT = 5;
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

/** "all six prices" when every value is money, else "all six figures". */
function groupOf(items: string[]): string {
  const count = items.length;
  const word = count < NUMBER_WORDS.length ? NUMBER_WORDS[count] : String(count);
  const money = items.every((i) => /^(A\$|AU\$|US\$|NZ\$|\$|£|€)/.test(i));
  return `all ${word} ${money ? 'prices' : 'figures'}`;
}

/** The reply line that names the samples by board, in plain words. Empty when there are none. */
export function samplesLine(samples: Sample[]): string {
  const boards = new Map<string, string[]>();
  const checks: string[] = [];
  for (const s of samples) {
    const list = boards.get(s.boardName) ?? [];
    for (const f of s.facts) {
      // A claim is for the person to check, not a figure to replace: it is named in plain words.
      if (f.kind === 'claim') { if (!checks.includes(f.shown)) checks.push(f.shown); continue; }
      if (!list.includes(f.shown)) list.push(f.shown);
    }
    if (list.length) boards.set(s.boardName, list);
  }
  const parts: string[] = [];
  if (boards.size > 0) {
    const named = [...boards].map(([name, items]) => `${name}: ${items.length >= GROUP_AT ? groupOf(items) : plainList(items)}.`);
    parts.push(`Samples to replace: ${named.join(' ')}`);
  }
  if (checks.length > 0) parts.push(`Check: ${plainList(checks)}.`);
  return parts.join(' ');
}
