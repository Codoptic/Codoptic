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

/** Tic's own files and its own earlier words prove nothing about a page. */
const fromOutside = (page: ReadPage) => !/^(?:file_|search_history$|remember|recall|make_document)/u.test(page.tool);

const ASKS_DIFFERENT = /\b(?:different|separate|distinct|unique)\s+(?:[\w-]+\s+){0,2}?(?:pages?|sources?|sites?|websites?|articles?|links?|addresses|urls?)\b/iu;

/** Two notes about the same page, when the finish line asks for a different one each. Null when it does not ask, or none are. */
export async function samePageProblem(condition: string, folder: string): Promise<string | null> {
  if (!ASKS_DIFFERENT.test(condition)) return null;
  const names = (await readdir(folder).catch(() => [] as string[])).filter((name) => /\.(?:md|txt)$/iu.test(name)).sort();
  const at = new Map<string, { address: string; names: string[] }>();
  for (const name of names) {
    const address = ADDRESS.exec(await readFile(path.join(folder, name), 'utf8').catch(() => ''))?.[1];
    if (!address) continue;
    const key = address.toLowerCase().replace(/^https?:\/\/(?:www\.)?/u, '').replace(/#.*$/u, '').replace(/\/$/u, '');
    at.set(key, { address, names: [...(at.get(key)?.names ?? []), name] });
  }
  const twice = [...at.values()].filter((item) => item.names.length > 1);
  if (!twice.length) return null;
  return `${twice.slice(0, SHOWN).map((item) => `${item.names.join(' and ')} are about the same page (${item.address})`).join('; ')}. Keep one and write the others about pages not used yet.`;
}

/** What is wrong with the quotes in a folder's notes, in plain words, or null. Null too when the finish line asks for none. */
export async function quoteProblem(condition: string, folder: string, pages: readonly ReadPage[]): Promise<string | null> {
  if (!ASKS_EXACT.test(condition)) return null;
  const names = (await readdir(folder).catch(() => [] as string[])).filter((name) => /\.(?:md|txt)$/iu.test(name)).sort();
  const read = pages.filter(fromOutside).map((page) => ` ${plain(page.text)} `);
  const wrong: string[] = [];
  for (const name of names) {
    const body = await readFile(path.join(folder, name), 'utf8').catch(() => '');
    const quote = QUOTE.exec(body)?.[1];
    const address = ADDRESS.exec(body)?.[1];
    // A quote with no address may come from anywhere, such as a file the person gave.
    if (!quote || !address) continue;
    const parts = quote.split(/\s*(?:…|\.{3}|\[[^\]]*\])\s*/u).map(plain).filter((part) => part.split(' ').length >= MIN_WORDS);
    if (parts.length && !parts.every((part) => read.some((page) => page.includes(` ${part} `)))) wrong.push(`${name} (${address})`);
  }
  if (!wrong.length) return null;
  const more = wrong.length > SHOWN ? ` and ${wrong.length - SHOWN} more` : '';
  return `The quote is not in any page opened here for ${wrong.slice(0, SHOWN).join(', ')}${more}. Open each page and copy one sentence exactly as it stands there, or use another page that opens.`;
}
