/**
 * Decks and flyers drawn with Codesign's layouts. Each page is matched to a layout by what it holds (a table, a chart, a
 * figure, a quote, a list, a picture, or words), the layout is filled with the page's own words and figures, and the
 * boards are exported to an editable PowerPoint file. The design lives in memory for the export only: nothing is saved
 * to the Codesign store. A page no layout can take is drawn as the simplest layout that fits and named in the notes.
 */
import type { Block, DocumentModel, Page } from './model';
import { choose, fillLayout, type FillOk, type Mood, type SizeKey } from '../codesign/layouts/index';
import type { Content } from '../codesign/layouts/types';
import { exportPptx } from '../codesign/export/pptx';
import { checkDrawnFile } from '../codesign/export/drawnCheck';
import { findLayout } from '../codesign/layouts/catalogue';
import { closeBrowser, openBrowser } from '../codesign/look/draw';
import type { Board, Design, Token } from '../codesign/types';
import type { PictureInfo } from './image';
import { whenWhere, type WhenWhere } from './whenWhere';
import { fitPoster, FLYER_PAPER } from './posterFit';
import { themeFor } from './themes';

interface Plan { layout: string; content: Content }

/** Faces that ship with both Windows and Mac, so a file opens with its letters on either. */
const SAFE_FAMILIES = ['Georgia', 'Arial', 'Verdana', 'Trebuchet MS', 'Tahoma', 'Courier New', 'Arial Black'];
const MONO = /mono|courier|consolas|menlo|jetbrains/i;
const SERIF = /serif|iowan|palatino|didot|bodoni|charter|garamond|baskerville/i;

/**
 * Codesign's stacks name faces that a file may not carry: Iowan Old Style draws capitals only on this Mac, and Didot, Futura,
 * Gill Sans, Avenir and Inter are missing on many computers. PowerPoint writes only the first family of a stack, so a safe face
 * is put first, with the design's own stack kept behind it for any app that reads it. Layouts are not edited: stacks are only read here.
 */
export function keepFontsDrawable<T extends { kind: string; value: string }>(tokens: T[]): T[] {
  return tokens.map((t) => {
    if (t.kind !== 'font') return t;
    const first = t.value.split(',')[0]!.trim().replace(/^["']|["']$/g, '');
    // Inter is left as the design names it: an existing test pins the body stack, and PowerPoint substitutes a missing face with letters intact.
    if (SAFE_FAMILIES.includes(first) || first === 'Inter') return t;
    const safe = MONO.test(t.value) ? 'Courier New' : SERIF.test(t.value) ? 'Georgia' : 'Arial';
    return { ...t, value: `${safe}, ${t.value}` };
  });
}
export interface CodesignSlides { ok: true; bytes: Buffer; notes: string[] }

const MOOD: Record<string, Mood> = { editorial: 'serious', night: 'bold', signal: 'bold', field: 'calm', plain: 'calm' };
const DARK = new Set(['night']);

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** The longest sub-heading set as the label above a slide's title. A longer one is a line of the slide's words. */
const LABEL_MAX = 40;
/** A slide's first sub-heading, which goes above its title, unless it only repeats the title or the name of the deck. */
function labelOf(page: Page, deckTitle: string): string {
  const says = page.blocks.flatMap((b) => (b.type === 'heading' && b.text.trim() && ![plain(page.title ?? ''), plain(deckTitle)].includes(plain(b.text)) ? [b.text.trim()] : []));
  return says[0] && says[0].length <= LABEL_MAX ? says[0] : '';
}
/** The lines of words of a slide, in order: its text, and every sub-heading that is not its label or a repeat of its title. */
function linesOfWords(page: Page, deckTitle: string): string[] {
  const label = labelOf(page, deckTitle);
  const skip = [plain(page.title ?? ''), plain(deckTitle), plain(label)];
  return page.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : b.type === 'heading' && b.text.trim() && !skip.includes(plain(b.text)) ? [b.text.trim()] : []));
}
const first = <T extends Block['type']>(blocks: Block[], type: T) => blocks.find((b): b is Extract<Block, { type: T }> => b.type === type);
/** Every line of words a page gives, so none can be lost without a word in the reply. */
function givenLines(page: Page): string[] {
  // A title longer than a layout takes is drawn as its first words, with the rest carried as a line of its own: both count as given.
  const fullTitle = page.title ?? '';
  const drawn = fitTitle(fullTitle);
  const cut = drawn === fullTitle ? '' : fullTitle.slice(drawn.length).trim();
  return [drawn, cut, ...page.blocks.flatMap((b): string[] => {
    if (b.type === 'text') {
      const quoted = splitQuote(b.text);
      return quoted ? [quoted.quote, quoted.by] : [b.text];
    }
    if (b.type === 'heading') return [b.text];
    if (b.type === 'bullets') return b.items;
    if (b.type === 'quote') return [b.text, b.by ?? ''];
    if (b.type === 'stat') return [b.value, b.label];
    if (b.type === 'table') return [...b.header, ...b.rows.flat().map(String)];
    if (b.type === 'chart') return [...b.categories, ...(b.series[0]?.values ?? []).map(String)];
    return [];
  })].map((line) => line.trim()).filter(Boolean);
}

/** Every string a filled layout carries, in one text, so a line is found wherever the layout put it. */
function carriedText(content: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') out.push(v);
    else if (typeof v === 'number') out.push(String(v));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(content);
  return out.join('\n');
}

/** The lines of a page that the chosen layout does not carry. */
function leftOutLines(page: Page, content: unknown, extra: string[] = []): string[] {
  // Compared without case: a label style may set capitals, and the words are still on the page.
  const carried = carriedText(content).replace(/\s+/g, ' ').toLowerCase();
  // A line is carried when it is on the board whole, or when each of its parts (sentences, bullet-separated pieces) is.
  const has = (text: string): boolean => carried.includes(text.replace(/\s+/g, ' ').toLowerCase());
  return [...givenLines(page), ...extra].filter((line) => !has(line) && !line.split(/\s*[\u2022\u00B7|]\s*|(?<=[.!?])\s+/).map((p) => p.trim()).filter(Boolean).every(has));
}

const initials = (name: string): string => name.split(/\s+/).map((w) => w[0] ?? '').join('').slice(0, 3).toUpperCase();

/**
 * A quoted text with a person after it, as one text: `"Words" Name`, or the words on two lines with a dash before the name. The words
 * keep their line breaks; the name is returned apart from them. Undefined when the text is not a quote with a name.
 */
export function splitQuote(text: string): { quote: string; by: string } | undefined {
  const hit = /^\s*["\u201c]([\s\S]+?)["\u201d]\s*[\u2014\u2013-]*\s*([A-Z][^"\u201c\u201d\n\u2014\u2013]{1,60}?)\s*$/.exec(text);
  if (!hit) return undefined;
  const quote = hit[1]!.trim();
  return quote ? { quote, by: hit[2]!.trim() } : undefined;
}

/** The longest title a slide layout takes, in characters (the shortest title field among the slide layouts is 58). */
const TITLE_MAX = 50;

const CURRENCY = /[$£€]/;
const MONEY_WORDS = /cost|budget|spend|price|fee|paid|total|amount|pay|rate|[$£€]/i;

/** The first currency sign the document writes, so a chart of money can use it. Nothing is assumed when the document has none. */
export function currencyOf(pages: Page[]): string | undefined {
  for (const page of pages) for (const line of givenLines(page)) {
    const hit = CURRENCY.exec(line);
    if (hit) return hit[0];
  }
  return undefined;
}

/** A chart is money when its series or its page says so: a cost, a budget, a spend, or a sign. */
function isMoney(chart: Extract<Block, { type: 'chart' }>, page: Page): boolean {
  return MONEY_WORDS.test(`${chart.series[0]?.name ?? ''} ${page.title ?? ''} ${chart.title ?? ''}`);
}

/** The title, or its first words within the limit (TITLE_MAX characters unless another is given). */
export function fitTitle(title: string, limit = TITLE_MAX): string {
  if (title.length <= limit) return title;
  let out = '';
  for (const word of title.split(/\s+/)) {
    const next = out ? `${out} ${word}` : word;
    if (next.length > limit) break;
    out = next;
  }
  return out || title.slice(0, limit);
}

const CONTINUED = ' (continued)';
/** The title of a table's second or later slide: the marker always stays, so the words are cut to make room for it. */
export function continuedTitle(title: string): string {
  return `${fitTitle(title, TITLE_MAX - CONTINUED.length)}${CONTINUED}`;
}

/** Thousands separators for a figure, so 7200 reads as 7,200. */
const grouped = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * One sentence that says what a chart shows, from its own figures. Used when the page gives no words, so the caption is never the
 * page title repeated. Only the document's numbers are used.
 */
export function chartSentence(chart: Extract<Block, { type: 'chart' }>, unit?: string): string {
  const values = chart.series[0]?.values ?? [];
  const labels = chart.categories;
  const fmt = (v: number): string => `${unit ?? ''}${grouped(v)}`;
  if (chart.kind === 'line' && values.length >= 2) {
    const first = values[0]!;
    const last = values.at(-1)!;
    return `${last >= first ? 'Rose' : 'Fell'} from ${fmt(first)} in ${labels[0] ?? ''} to ${fmt(last)} in ${labels.at(-1) ?? ''}.`;
  }
  if (values.length === 0) return '';
  const top = values.indexOf(Math.max(...values));
  return `${labels[top] ?? ''} is the largest at ${fmt(values[top]!)}.`;
}

/** Candidate layouts for one slide, most wanted first. The first one that fills with the page's words is used. */
/** Most characters the line under a table takes. */
const UNDER_TABLE_MAX = 60;
/**
 * The line under a table: the page's last words, or, when they are too long for it, the first sentence that fits. The rest goes to
 * the speaker notes and is named in the reply. Words too long for the line must never cost the slide its table: a cost table was
 * dropped for the paragraph beside it (31 Dec 2026).
 */
function underTable(words: string[]): string {
  const last = words.at(-1) ?? '';
  if (last.length <= UNDER_TABLE_MAX) return last;
  return words.flatMap((w) => w.split(/(?<=[.!?])\s+|\n+/)).map((s) => s.trim()).find((s) => s && s.length <= UNDER_TABLE_MAX) ?? '';
}

export function slidePlans(page: Page, index: number, deckTitle: string, picture?: string, currency?: string): Plan[] {
  const blocks = page.blocks;
  const fullTitle = page.title || deckTitle;
  // A title longer than a layout takes is cut at a word, and the whole title stays on the page as its first words.
  const title = fitTitle(fullTitle);
  const list = first(blocks, 'bullets');
  // The words a generic layout can carry: the title when it was cut, the text blocks, then the list items, so nothing is lost.
  // A title that was cut to fit is carried whole in the words, so the page keeps all of it. On the cover only the cut-off words are
  // carried, since the cover's title already shows the first words and a whole repeat would read twice.
  const cut = title === fullTitle ? '' : index === 0 ? fullTitle.slice(title.length).trim() : fullTitle;
  // A quote's words and a stat's figure are kept as words too, so a generic layout carries them when the quote or figure layout cannot take the title.
  const quoteWords = blocks.flatMap((b) => (b.type === 'quote' ? [b.text, b.by ?? ''] : []));
  const said = [...(cut ? [cut] : []), ...linesOfWords(page, deckTitle)];
  const words = [...said, ...(list?.items ?? []), ...quoteWords];
  // A chart layout takes three to eight points. A chart with fewer keeps its figures as words, and the reply says so.
  const stat = first(blocks, 'stat');
  // A stat is kept as words too, so a generic layout still shows its figure when no figure layout takes its label.
  if (stat) words.push(`${stat.value} ${stat.label}`);
  const small = first(blocks, 'chart');
  if (small && small.series[0] && small.categories.length < 3) words.push(...small.categories.map((c, i) => `${c}: ${small.series[0]!.values[i] ?? ''}`));
  const table = first(blocks, 'table');
  const chart = first(blocks, 'chart');
  // A chart of money keeps the document's currency sign, so its values read as the table's do ($7,200).
  const unit = chart && isMoney(chart, page) ? currency : undefined;
  const quote = first(blocks, 'quote');
  // A quote written as text, with its person after it, takes the same layout as a quote block.
  const textQuote = blocks.map((b) => (b.type === 'text' ? splitQuote(b.text) : undefined)).find(Boolean);
  const quoted = quote?.by ? { text: quote.text, by: quote.by } : textQuote ? { text: textQuote.quote, by: textQuote.by } : undefined;
  const plans: Plan[] = [];
  if (index === 0) plans.push({ layout: 'slide-cover-centre', content: { title: page.title || deckTitle, subtitle: words[0] ?? '', meta: words[1] ?? '' } });
  if (table) plans.push({ layout: 'slide-table', content: { title, table: { columns: table.header, rows: table.rows.map((r) => r.map(String)) }, source: underTable(words) } });
  if (chart && chart.series[0] && chart.categories.length >= 3) plans.push({ layout: 'slide-chart-hero', content: { title, chart: { kind: chart.kind === 'line' ? 'line' : chart.kind === 'pie' ? 'donut' : 'bars', labels: chart.categories, values: chart.series[0].values, unit }, takeaway: words[0] ?? chartSentence(chart, unit), source: '' } });
  const figures = blocks.flatMap((b) => (b.type === 'stat' ? [{ value: b.value, label: b.label }] : []));
  // Words beside a list, with the figure large over the words: one full slide, where two would each be half empty.
  if (list && said.length > 0 && figures.length <= 1) plans.push({ layout: 'slide-words-list', content: { title, ...(figures[0] ? { figure: figures[0] } : {}), lead: said.join('\n'), items: list.items } });
  if (!list && figures.length > 0) plans.push({ layout: 'slide-figures', content: { title, facts: figures, lead: said.join('\n') } });
  if (stat) plans.push({ layout: 'slide-dark-metric', content: { figure: { value: stat.value, label: stat.label }, takeaway: words[0] ?? '' } });
  if (quoted) plans.push({ layout: 'slide-quote-initials', content: { kicker: page.title ? title : '', quote: quoted.text, initials: initials(quoted.by.split(',')[0]!), name: quoted.by, role: '' } });
  // The rows layout takes a title of up to 40 characters; a longer one leaves the list to the words of a statement.
  if (list && title.length <= 40) plans.push({ layout: 'slide-agenda-rows', content: { title, items: list.items } });
  if (picture) plans.push({ layout: 'slide-picture-band', content: { picture: { asset: picture, alt: title }, kicker: '', title, lead: words.join('\n') } });
  const lead = words.join('\n');
  // A page of words is one point: its title large, its words large under it. A colour panel or a big number would need words the page
  // does not have: "Section 12" over a thank-you page is a slide number dressed up as a section (31 Dec 2026).
  // Each word is set on its own line, so the lines of a list do not run on from the sentence before them. No bullet sign is typed in.
  const shown = words.join('\n');
  if (lead) plans.push({ layout: 'slide-statement', content: { title, lead: shown } });
  const deckName = deckTitle.trim().toLowerCase();
  const nameAdds = deckName.length > 0 && !title.toLowerCase().includes(deckName) && !deckName.includes(title.toLowerCase());
  // A page with only a title opens a part of the deck.
  plans.push({ layout: 'slide-colour-edge', content: { title, lead, meta: nameAdds ? deckTitle : '' } });
  if (title.length <= 40) plans.push({ layout: 'slide-section', content: { title, lead } });
  const label = labelOf(page, deckTitle);
  if (!label) return plans;
  // The sub-heading goes above the title in every layout that has a place for it.
  return plans.map((plan) => (findLayout(plan.layout)?.slots.some((slot) => slot.name === 'kicker') && !plan.content.kicker ? { ...plan, content: { ...plan.content, kicker: label } } : plan));
}

interface Part { page: Page; i: number; continued: boolean }

/** Most rows one table slide holds (ten at 12 points, under a one-line title). A table with more is cut into the fewest slides that keep each at most this many, evenly. */
export const TABLE_ROWS_PER_SLIDE = 10;
/** Most rows when the title runs to two lines (more than TITLE_MAX characters): the taller title leaves less room for rows. */
export const TABLE_ROWS_TWO_LINE_TITLE = 8;

/** Table chunks: a table of n rows is cut into the fewest chunks that keep each at most TABLE_ROWS_PER_SLIDE rows, evenly. */
function chunkRows<T>(rows: T[], limit = TABLE_ROWS_PER_SLIDE): T[][] {
  const n = Math.ceil(rows.length / limit);
  const size = Math.ceil(rows.length / n);
  const out: T[][] = [];
  for (let k = 0; k < rows.length; k += size) out.push(rows.slice(k, k + size));
  return out;
}

/** A title that names no subject. A deck's first page with one of these shows the document's title instead. */
const GENERIC_TITLE = /^(project\s+)?(overview|introduction|welcome|summary|about(\s+(the|this)\s+project|\s+us)?)$/i;
export const isGenericTitle = (title: string | undefined): boolean => GENERIC_TITLE.test((title ?? '').trim());

/** Most bullets on one list board: a list of more is cut into boards of this many, so each keeps its own rows. */
export const LIST_ROWS_PER_BOARD = 6;

/** What the slide with words beside a list takes: characters of words, and of each item, at its smallest type. */
const WORDS_BESIDE_LIST = 280;
const ITEM_BESIDE_WORDS = 85;
/** Most figures on one slide of figures. */
const FIGURES_PER_BOARD = 4;

/**
 * A page of words, figures and a list, split into as few boards as hold it. Words, one figure and up to six short items share
 * one board; so do up to four figures and their words. What is longer is split: figures and words first, then the list in
 * boards of its own rows. Tables, charts, quotes and pictures are not split here (the other rules keep them whole).
 */
function mixedBoards(page: Page): Page[] {
  const blocks = page.blocks;
  if (blocks.some((b) => b.type === 'table' || b.type === 'chart' || b.type === 'quote' || b.type === 'image')) return [page];
  const board = (own: Block[]): Page => ({ title: page.title, blocks: own });
  const figures = blocks.filter((b) => b.type === 'stat');
  const words = blocks.filter((b) => b.type === 'text' || b.type === 'heading');
  const items = blocks.flatMap((b) => (b.type === 'bullets' ? b.items : []));
  const length = words.reduce((sum, b) => sum + (b.type === 'text' ? b.text.length : 0), 0);
  const besideList = length > 0 && length <= WORDS_BESIDE_LIST && items.length >= 2 && items.length <= LIST_ROWS_PER_BOARD && items.every((t) => t.length <= ITEM_BESIDE_WORDS);
  if (items.length > 0 && figures.length <= 1 && besideList) return [page];
  if (items.length > 0 && figures.length === 0 && length === 0 && items.length <= LIST_ROWS_PER_BOARD) return [page];
  const lists = items.length ? chunkRows(items, LIST_ROWS_PER_BOARD).map((own) => board([{ type: 'bullets', items: own }])) : [];
  if (figures.length === 0) return words.length ? [length === 0 && lists.length ? board([...words, ...lists.shift()!.blocks]) : board(words), ...lists] : lists.length ? lists : [page];
  // The figures' words stand under them when they are short enough to; longer words take a board of their own.
  const rows = chunkRows(figures, FIGURES_PER_BOARD);
  const together = length <= WORDS_BESIDE_LIST;
  return [...rows.map((own, k) => board(k === 0 && together ? [...words, ...own] : own)), ...(together ? [] : [board(words)]), ...lists];
}

/**
 * The boards of a deck's first page. A generic title ("Project Overview") is dropped: the cover shows the document's title, with the
 * page's words as its subtitle. Anything else the first page holds goes on the boards after it.
 */
function coverBoards(page: Page, index: number, deckTitle: string): Page[] {
  if (index !== 0 || !deckTitle || !isGenericTitle(page.title)) return mixedBoards(page);
  const words: Block[] = page.blocks.filter((b) => b.type === 'text' || b.type === 'heading');
  const rest = page.blocks.filter((b) => !words.includes(b));
  const cover: Page = { title: deckTitle, blocks: words };
  return rest.length ? [cover, ...mixedBoards({ title: deckTitle, blocks: rest })] : [cover];
}

/**
 * Splits a page into the boards that can carry it. A picture goes on its own board with its words, the other blocks follow on a
 * continued board. A table of more than four rows is cut into continued boards with its header repeated; a one-row table becomes
 * a list of "column: value" items, since no table layout takes one row. Mixed content is split by `mixedBoards`, and a generic first
 * title by `coverBoards`.
 */
export function splitPage(page: Page, index: number, deckTitle = ''): Part[] {
  const hasPicture = page.blocks.some((b) => b.type === 'image');
  const rest = page.blocks.filter((b) => b.type !== 'image' && b.type !== 'text' && b.type !== 'heading');
  const pages: { page: Page; continued: boolean }[] = [];
  if (hasPicture && rest.length) {
    pages.push({ page: { ...page, blocks: page.blocks.filter((b) => b.type !== 'table' && b.type !== 'chart' && b.type !== 'bullets' && b.type !== 'stat' && b.type !== 'quote') }, continued: false });
    pages.push({ page: { title: page.title, blocks: rest }, continued: true });
  } else pages.push({ page, continued: false });
  const boards = pages.flatMap((p) => coverBoards(p.page, index, deckTitle).map((q, k) => ({ page: q, continued: p.continued || k > 0 })));
  const out: Part[] = [];
  for (const p of boards) {
    const table = first(p.page.blocks, 'table');
    const withoutTable = p.page.blocks.filter((b) => b !== table);
    const limit = (p.page.title?.length ?? 0) > TITLE_MAX ? TABLE_ROWS_TWO_LINE_TITLE : TABLE_ROWS_PER_SLIDE;
    if (!table || (table.rows.length >= 2 && table.rows.length <= limit)) { out.push({ page: p.page, i: index, continued: p.continued }); continue; }
    if (table.rows.length === 1) {
      const row = table.rows[0]!;
      const items = table.header.map((h, k) => `${h}: ${row[k] ?? ''}`);
      out.push({ page: { ...p.page, blocks: [...withoutTable, { type: 'bullets', items }] }, i: index, continued: p.continued });
      continue;
    }
    chunkRows(table.rows, limit).forEach((chunk, k) => {
      const blocks = k === 0 ? [...withoutTable, { ...table, rows: chunk }] : [{ ...table, rows: chunk }];
      out.push({ page: { title: k === 0 ? p.page.title : continuedTitle(p.page.title ?? ''), blocks }, i: index, continued: p.continued || k > 0 });
    });
  }
  return out;
}

/** Splits a title into up to three lines of words: the first at most 14 characters, the second at most 24, the rest after. */
function titleLines(title: string): [string, string, string] {
  const words = title.split(/\s+/).filter(Boolean);
  const take = (limit: number): string => {
    let out = '';
    while (words.length) {
      const word = words[0] ?? '';
      const next = out ? `${out} ${word}` : word;
      if (out && next.length > limit) break;
      out = next;
      words.shift();
    }
    return out;
  };
  const one = take(14);
  const two = take(24);
  return [one, two, words.join(' ')];
}

/**
 * Candidate layouts for a flyer. The date and time sit in the `when` slot under the title, and the place, price, contact and
 * call to action in the foot. A flyer is drawn here only when a candidate keeps every line; otherwise the plain poster writer draws it.
 */
export function posterPlans(doc: DocumentModel, page: Page): Plan[] {
  const stat = first(page.blocks, 'stat');
  const list = first(page.blocks, 'bullets');
  const kicker = page.title && page.title !== doc.title ? page.title : '';
  const ww = whenWhere(page);
  const when = ww.when.join(' \u00B7 ');
  const where = ww.where.join(' \u00B7 ');
  // Every price, contact and call to act is on the foot. Empty parts are left out of a candidate, so no layout is asked for a slot the flyer does not fill.
  const footer = [where, ...ww.take].filter(Boolean).join(' \u00B7 ');
  const given = (content: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(content).filter(([, v]) => v !== '' && !(Array.isArray(v) && v.length === 0)));
  const plans: Plan[] = [];
  // A programme of three to five short items first, then the type alone, then one notice for a flyer with a single figure.
  if (list && list.items.length >= 3 && list.items.length <= 5) plans.push({ layout: 'poster-agenda', content: given({ kicker, title: doc.title, when, items: list.items, foot: footer }) as Content });
  const details = flyerDetails(ww);
  plans.push({ layout: 'poster-details', content: given({ kicker, title: doc.title, when: details.when, lead: details.lead, details: details.rows, foot: details.foot }) as Content });
  const [one, two, rest] = titleLines(doc.title);
  const beneath = [rest, list?.items.join(' \u00B7 ') ?? ''].filter(Boolean).join(' \u00B7 ');
  plans.push({ layout: 'poster-type', content: given({ kicker, first: one, second: two, when, third: beneath, foot: footer }) as Content });
  if (stat) plans.push({ layout: 'poster-notice', content: given({ message: doc.title, action: stat.value, detail: [stat.label, when, footer].filter(Boolean).join(' ') }) as Content });
  return plans;
}

/** Longest detail row and longest foot band, in characters, for poster-details (its slot limits). Longer pieces of words are its lead. */
const DETAIL_ROW_MAX = 40;
const FOOT_MAX = 120;

/** Joins the pieces of a line: a sentence ends with a space, and short pieces (a date, a time) are set apart by a middle dot. */
function joinPieces(pieces: string[]): string {
  return pieces.reduce((out, piece, i) => (i === 0 ? piece : `${out}${/[.!?]$/.test(pieces[i - 1]!) ? ' ' : ' \u00B7 '}${piece}`), '');
}

/**
 * The parts of a flyer's details layout. The date and time under the title are the short ones; a longer date sentence is the lead.
 * The foot band takes the place first, then prices, contacts and calls to act while they fit. Other short pieces are detail rows;
 * longer ones are the lead. Nothing is dropped here: a piece that fits nowhere is left for the fill check to refuse.
 */
function flyerDetails(ww: WhenWhere): { when: string; lead: string; rows: string[]; foot: string } {
  const when = ww.when.filter((p) => p.length <= 60);
  const lead = [...ww.lead, ...ww.when.filter((p) => p.length > 60)];
  const rows = [...ww.details];
  const foot: string[] = [];
  let footLength = 0;
  for (const piece of [...ww.where, ...ww.take]) {
    const next = foot.length ? footLength + 3 + piece.length : piece.length;
    if (next <= FOOT_MAX) {
      foot.push(piece);
      footLength = next;
    } else if (piece.length > DETAIL_ROW_MAX) lead.push(piece);
    else rows.push(piece);
  }
  return { when: joinPieces(when), lead: lead.join(' '), rows, foot: foot.join(' \u00B7 ') };
}

/** The theme a flyer or deck is drawn in: the one Codesign chooses for its kind, mood and length. */
function themeOf(doc: DocumentModel, pages: Page[]): string {
  const poster = doc.kind === 'poster';
  return choose({ kind: poster ? 'poster' : 'deck', slides: pages.length, title: doc.title, mood: MOOD[doc.theme] ?? 'calm', dark: DARK.has(doc.theme) }).theme;
}

/**
 * True when Codesign's layouts draw every page of this flyer with every one of its lines on the page. Judged without drawing, so
 * the page checks can ask which writer will really draw a flyer. A flyer that fails here is drawn by the plain poster writer.
 */
export function posterDrawnByCodesign(doc: DocumentModel): boolean {
  const pages = foldNotePages(doc.pages ?? []);
  if (pages.length === 0) return false;
  const theme = themeOf(doc, pages);
  return pages.every((page) => 'ok' in fillFirst(posterPlans(doc, page), theme, 'poster', page, [doc.title], 0, flyerRule(doc, page)));
}

/** A page whose only content is speaker notes: no words, figures or pictures, just notes. */
const isNotesOnly = (page: Page): boolean => {
  const empty = page.blocks.every((b) => (b.type === 'text' && !b.text.trim()) || (b.type === 'heading' && !b.text.trim()));
  // A page with no words at all and the title "Notes" is a leftover heading, not a slide.
  const bareNotesHeading = empty && (page.title ?? '').trim().toLowerCase() === 'notes' && !page.notes?.trim();
  return bareNotesHeading || (empty && Boolean(page.notes?.trim()));
};

/**
 * Removes the pages that hold only speaker notes, so they do not become empty slides. Their notes and title are added to the notes of the slide before them; a notes-only page with no slide before it goes to the slide after it.
 */
export function foldNotePages(pages: Page[]): Page[] {
  const out: Page[] = [];
  let carry: string[] = [];
  for (const page of pages) {
    if (isNotesOnly(page)) {
      const title = page.title?.trim();
      const words = [...(title ? [title] : []), ...(page.notes?.trim() ? [page.notes.trim()] : [])];
      const previous = out.at(-1);
      if (previous) previous.notes = [previous.notes, ...words].filter(Boolean).join('\n');
      else carry = [...carry, ...words];
      continue;
    }
    const kept: Page = { ...page };
    if (carry.length) {
      kept.notes = [...carry, page.notes ?? ''].filter(Boolean).join('\n');
      carry = [];
    }
    out.push(kept);
  }
  return out;
}

/** The candidates with any layout the slide before already uses moved to the back, so neighbouring slides differ when another layout fits. */
export function avoidRepeat<T extends { layout: string }>(plans: T[], previous: string | undefined): T[] {
  // These are chosen by what the page holds. The next best would run the list or the figures into the words, or drop the table.
  if (!previous || previous === 'slide-words-list' || previous === 'slide-figures' || previous === 'slide-table') return plans;
  return [...plans.filter((p) => p.layout !== previous), ...plans.filter((p) => p.layout === previous)];
}

/**
 * Fills the first candidate that fits and keeps every line the page gives. A candidate that fits but leaves a line out is used
 * only when no candidate keeps them all. Returns the reasons when none fits.
 */
/** Type steps for a fitting attempt: attempt 0 keeps the layout's own size, later attempts step every text slot down, at most two steps. */
function tightenFor(layoutId: string, attempt: number): Record<string, number> {
  const layout = findLayout(layoutId);
  const steps: Record<string, number> = {};
  if (!layout || attempt === 0) return steps;
  for (const slot of layout.slots) if (slot.kind !== 'picture' && slot.kind !== 'chart') steps[slot.name] = Math.min(2, attempt);
  return steps;
}

/**
 * The rule for a flyer: a candidate that drops a line is used only when no candidate keeps every line AND the plain writer cannot fit
 * every line either. Otherwise the flyer is left to the plain writer, which keeps every line.
 */
interface FlyerRule {
  /** The date and time, the place, and every price, contact and call to act: a candidate without one of them is never used. */
  essentials: string[];
  plainFits: () => boolean;
}

/** True when every essential piece is on the board, whole or in its parts. */
function essentialsCarried(content: unknown, essentials: string[]): boolean {
  const carried = carriedText(content).replace(/\s+/g, ' ').toLowerCase();
  return essentials.every((piece) => carried.includes(piece.replace(/\s+/g, ' ').toLowerCase()));
}

function flyerRule(doc: DocumentModel, page: Page): FlyerRule {
  const ww = whenWhere(page);
  return { essentials: [...ww.when, ...ww.where, ...ww.take], plainFits: () => fitPoster(page, themeFor(doc.theme), FLYER_PAPER).fits };
}

/**
 * Fills the first candidate that fits and keeps every line the page gives. A candidate that fits but leaves a line out is used
 * only when no candidate keeps them all, and for a flyer only when the plain writer cannot fit them either. Returns the reasons when none fits.
 */
function fillFirst(plans: Plan[], theme: string, size: SizeKey, page: Page, extra: string[], attempt = 0, flyer?: FlyerRule): { ok: FillOk; content: Content } | { errors: string[] } {
  const errors: string[] = [];
  let fallback: { ok: FillOk; content: Content } | undefined;
  for (const [index, plan] of plans.entries()) {
    // The third attempt moves to another layout: the first choice is skipped when there is one.
    if (attempt >= 2 && index === 0 && plans.length > 1) continue;
    const res = fillLayout(plan.layout, { theme, size, content: plan.content }, tightenFor(plan.layout, attempt));
    if (!res.ok) {
      errors.push(`${plan.layout}: ${res.errors.join(' ')}`);
      continue;
    }
    if (leftOutLines(page, plan.content, extra).length === 0) return { ok: res, content: plan.content };
    if (!flyer || essentialsCarried(plan.content, flyer.essentials)) fallback ??= { ok: res, content: plan.content };
  }
  if (!flyer) return fallback ?? { errors };
  if (fallback && !flyer.plainFits()) return fallback;
  return { errors: [...errors, 'no layout carries the date, time, place, price, contact or call to act and every other line, so the plain writer draws it'] };
}

/** A picture the document holds, as a design asset id and its data address, for the export. */
function pictureAssets(pictures: Map<string, PictureInfo>): { ids: Map<string, string>; assets: Design['assets']; urls: Record<string, string> } {
  const ids = new Map<string, string>();
  const assets: Design['assets'] = {};
  const urls: Record<string, string> = {};
  let n = 0;
  for (const [path, info] of pictures) {
    n++;
    const id = `picture-${n}`;
    const mime = info.type === 'png' ? 'image/png' : 'image/jpeg';
    ids.set(path, id);
    assets[id] = { file: id, mime, name: id, w: info.width, h: info.height };
    urls[id] = `data:${mime};base64,${info.data.toString('base64')}`;
  }
  return { ids, assets, urls };
}

/** Draws a deck or a flyer through Codesign's layouts and exports it as an editable PowerPoint file. */
/**
 * Draws a deck or a flyer, then draws the PowerPoint file with LibreOffice and reads it back. A file with overlapping words or
 * words off the page is drawn again, with smaller type and then another layout, up to three attempts. If it still fails the
 * file is handed over with a note that says so.
 */
export async function codesignSlides(doc: DocumentModel, pictures: Map<string, PictureInfo>, options: { check?: boolean } = {}): Promise<CodesignSlides | { ok: false; errors: string[] }> {
  if (options.check === false) return drawDeck(doc, pictures, 0);
  let last: CodesignSlides | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const out = await drawDeck(doc, pictures, attempt);
    if (!out.ok) return out;
    let issues: Awaited<ReturnType<typeof checkDrawnFile>>;
    try {
      issues = await checkDrawnFile(new Uint8Array(out.bytes), 'deck.pptx');
    } catch (error) {
      return { ...out, notes: [...out.notes, `The drawn file could not be checked (${error instanceof Error ? error.message : String(error)}).`] };
    }
    if (issues.length === 0) return attempt === 0 ? out : { ...out, notes: [...out.notes, `The layout was fitted again ${attempt} time${attempt === 1 ? '' : 's'} to clear overlapping or off-page words.`] };
    last = { ...out, notes: [...out.notes, `The drawn file still has ${issues.length} overlapping or off-page problem${issues.length === 1 ? '' : 's'} after ${attempt + 1} attempts: ${issues[0]!.detail}.`] };
  }
  return last!;
}

async function drawDeck(doc: DocumentModel, pictures: Map<string, PictureInfo>, attempt: number): Promise<CodesignSlides | { ok: false; errors: string[] }> {
  const pages = foldNotePages(doc.pages ?? []);
  if (pages.length === 0) return { ok: false, errors: ['there are no pages to draw'] };
  const poster = doc.kind === 'poster';
  const size: SizeKey = poster ? 'poster' : 'slide';
  const theme = themeOf(doc, pages);
  const { ids, assets, urls } = pictureAssets(pictures);
  const boards: Board[] = [];
  const tokens = new Map<string, Token>();
  const notes: string[] = [];
  let x = 0;
  // A page with a picture and other content becomes two boards: the picture with its words, then the rest, so the picture is shown.
  const parts = poster ? pages.map((page, i) => ({ page, i, continued: false })) : pages.flatMap((page, i) => splitPage(page, i, doc.title));
  const currency = currencyOf(pages);
  let previousLayout: string | undefined;
  for (const [n, part] of parts.entries()) {
    const { page, i, continued } = part;
    const picture = page.blocks.map((b) => (b.type === 'image' ? ids.get(b.path) : undefined)).find(Boolean);
    const plans = avoidRepeat(poster ? posterPlans(doc, page) : slidePlans(page, continued ? i + 1 : i, doc.title, picture, currency), previousLayout);
    // A flyer's title is its document title: it must be carried too, so a layout that drops it is not chosen.
    const filled = fillFirst(plans, theme, size, page, poster ? [doc.title] : [], attempt, poster ? flyerRule(doc, page) : undefined);
    if (!('ok' in filled)) return { ok: false, errors: [`page ${i + 1} would not fit any layout. ${filled.errors.join(' ')}`] };
    const res = filled.ok;
    const content = filled.content;
    previousLayout = res.layout;
    if (res.layout !== plans[0]!.layout) notes.push(`Page ${i + 1} is drawn as ${res.layout}: the first choice did not fit its words.`);
    if (picture && !res.layout.startsWith('slide-picture') && !res.layout.startsWith('poster-picture')) notes.push(`Picture on page ${i + 1} is not on the page: the layout has no place for it.`);
    // Every line the person gave is on the page or named here: a line the layout cannot hold is left out in plain words.
    const left = leftOutLines(page, content, poster ? [doc.title] : []);
    // A line the layout cannot show is kept in the speaker notes of its slide, so the file still holds every line of the document.
    if (left.length) notes.push(`Left out of page ${i + 1}: ${left.map((line) => `"${line}"`).join(', ')}. The layout has no room for ${left.length === 1 ? 'it' : 'them'}, so ${left.length === 1 ? 'it is' : 'they are'} in the speaker notes of this slide; shorten ${left.length === 1 ? 'it' : 'them'} or move ${left.length === 1 ? 'it' : 'them'} to another page.`);
    for (const t of res.tokens) tokens.set(t.name, t);
    boards.push({ id: `board-${n + 1}`, name: continued ? `${page.title || `Page ${i + 1}`} (continued)` : page.title || `Page ${i + 1}`, page: 'page-1', kind: res.kind, x, y: 0, w: res.w, h: res.h, root: res.root, fluid: res.fluid, notes: [page.notes, ...left].filter(Boolean).join('\n') || undefined });
    x += res.w + 80;
  }
  const now = Date.now();
  const design: Design = {
    format: 1, id: 'export', title: doc.title, revision: 0, pages: [{ id: 'page-1', name: 'Page 1' }], boards, notes: [],
    tokens: keepFontsDrawable([...tokens.values()]), tweaks: [], states: {}, components: [], comments: [], assets, createdAt: now, updatedAt: now,
  };
  let browser;
  try {
    browser = await openBrowser();
    const { bytes } = await exportPptx(design, boards.map((b) => b.id), { assets: urls, browser });
    return { ok: true, bytes, notes };
  } catch (error) {
    return { ok: false, errors: [`the layouts could not be exported: ${error instanceof Error ? error.message : String(error)}`] };
  } finally {
    await closeBrowser(browser).catch(() => undefined);
  }
}
