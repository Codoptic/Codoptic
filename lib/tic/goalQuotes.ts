/**
 * When a finish line asks for quotes copied word for word, code compares each “Quote:” line with the pages Tic really opened. On
 * 31 Dec 2026 a goal wrote fifteen notes whose quotes were its own words, beside real addresses, and nothing noticed.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/** One result a tool gave, as the conversation keeps it. */
export interface ReadPage { tool: string; text: string }

const ASKS_EXACT = /\b(?:word[- ]for[- ]word|verbatim|exact (?:quotes?|words|wording|sentences?)|quoted? exactly|copied exactly)\b/iu;
const QUOTE = /^\s*(?:[-*>]\s*)?\**quote\**\s*:\**\s*(\S.*)$/imu;
const ADDRESS = /^\s*(?:[-*>]\s*)?\**(?:url|link|address|source)\**\s*:\**\s*.*?(https?:\/\/[^\s<>)\]]+)/imu;
/** Fewer words than this are found in many pages by chance, and say nothing either way. */
const MIN_WORDS = 4;
const SHOWN = 6;

/** Letters and figures only, so curly quotes, dashes, line breaks and Markdown marks do not make a true quote look false. */
const plain = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The words of a page as a quote may copy them. A PDF marks its pages "[page 2]", and a word it split at a line end is one
 * word: with a soft hyphen or a real hyphen at the break, both joins are tried, and the text as it lies is tried too. Nothing
 * else is joined, so no word is added that the page does not hold.
 */
const pageForms = (text: string): string[] => {
  const marked = text.replace(/\[page \d+\]/gu, '\n');
  const forms = new Set<string>();
  for (const soft of [false, true]) {
    for (const real of [false, true]) {
      let form = marked;
      if (soft) form = form.replace(/(\p{L})\u00ad[ \t]*\r?\n[ \t]*(\p{L})/gu, '$1$2');
      if (real) form = form.replace(/(\p{L})-[ \t]*\r?\n[ \t]*(\p{L})/gu, '$1$2');
      forms.add(plain(form.replace(/\u00ad/gu, '')));
    }
  }
  return [...forms].map((form) => ` ${form} `);
};

/** Tic's own files and its own earlier words prove nothing about a page. */
const fromOutside = (page: ReadPage) => !/^(?:file_|search_history$|remember|recall|make_document)/u.test(page.tool);

/** An address as it is compared: no scheme, no "www", no fragment and no last slash. */
const bare = (address: string) => address.toLowerCase().replace(/^https?:\/\/(?:www\.)?/u, '').replace(/#.*$/u, '').replace(/[/.,;]+$/u, '');

const ASKS_DIFFERENT = /\b(?:different|separate|distinct|unique)\s+(?:[\w-]+\s+){0,2}?(?:pages?|sources?|sites?|websites?|articles?|links?|addresses|urls?)\b/iu;

/** Two notes about the same page, when the finish line asks for a different one each. Nothing is said when it does not ask. */
export async function checkSamePage(condition: string, folder: string): Promise<QuoteCheck> {
  if (!ASKS_DIFFERENT.test(condition)) return { problem: null, told: null };
  const names = (await readdir(folder).catch(() => [] as string[])).filter((name) => /\.(?:md|txt)$/iu.test(name)).sort();
  const at = new Map<string, { address: string; names: string[] }>();
  for (const name of names) {
    const address = ADDRESS.exec(await readFile(path.join(folder, name), 'utf8').catch(() => ''))?.[1];
    if (!address) continue;
    const key = bare(address);
    at.set(key, { address, names: [...(at.get(key)?.names ?? []), name] });
  }
  const twice = [...at.values()].filter((item) => item.names.length > 1);
  if (!twice.length) return { problem: null, told: at.size > 1 ? `The ${at.size} notes that give an address each give a different one` : null };
  return { told: null, problem: `${twice.slice(0, SHOWN).map((item) => `${item.names.join(' and ')} are about the same page (${item.address})`).join('; ')}. Keep one and write the others about pages not used yet.` };
}

/** What is wrong with the quotes in a folder's notes, and what was found to be right, which is told to the final check as evidence. */
export interface QuoteCheck { problem: string | null; told: string | null }

/** Nothing is said when the finish line does not ask for exact quotes, or no note has a quote beside an address. */
export async function checkQuotes(condition: string, folder: string, pages: readonly ReadPage[]): Promise<QuoteCheck> {
  if (!ASKS_EXACT.test(condition)) return { problem: null, told: null };
  const names = (await readdir(folder).catch(() => [] as string[])).filter((name) => /\.(?:md|txt)$/iu.test(name)).sort();
  const read = pages.filter(fromOutside).map((page) => ({ forms: pageForms(page.text), raw: page.text.toLowerCase() }));
  const wrong: string[] = [];
  let right = 0;
  let sameAddress = 0;
  for (const name of names) {
    const body = await readFile(path.join(folder, name), 'utf8').catch(() => '');
    const quote = QUOTE.exec(body)?.[1];
    const address = ADDRESS.exec(body)?.[1];
    // A quote with no address may come from anywhere, such as a file the person gave.
    if (!quote || !address) continue;
    const parts = quote.split(/\s*(?:…|\.{3}|\[[^\]]*\])\s*/u).map((part) => plain(part.replace(/\u00ad/gu, ''))).filter((part) => part.split(' ').length >= MIN_WORDS);
    if (!parts.length) continue;
    const found = (part: string, page: { forms: string[] }) => page.forms.some((form) => form.includes(` ${part} `));
    const holds = (page: { forms: string[] }) => parts.every((part) => found(part, page));
    if (!parts.every((part) => read.some((page) => found(part, page)))) { wrong.push(`${name} (${address})`); continue; }
    right += 1;
    if (read.some((page) => page.raw.includes(bare(address)) && holds(page))) sameAddress += 1;
  }
  // The final check sees only what a tool returned in the last turn, so what code compared has to be said.
  const told = right ? `Codoptic compared the quotes in the notes with the text of the web pages opened in this conversation: ${right} of ${right + wrong.length} are there word for word, and for ${sameAddress} of them the page is the one at the note's address, so that address opened.` : null;
  if (!wrong.length) return { problem: null, told };
  const more = wrong.length > SHOWN ? ` and ${wrong.length - SHOWN} more` : '';
  return { told, problem: `The quote is not in any page opened here for ${wrong.slice(0, SHOWN).join(', ')}${more}. Open each page and copy one sentence exactly as it stands there, or use another page that opens.` };
}
