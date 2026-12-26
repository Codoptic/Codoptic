import type { ToolSpec } from '@/lib/agent/providers';
import { searchWeb } from '@/lib/search/webSearch';
import { ask, type Ask } from './tester';

/**
 * What the work must match but the request and the project do not say: a file format, a protocol, a public API. It is looked up before
 * any code is written. A model asked to write a format it half remembers does not notice that it is guessing: one spent 316 turns on a
 * music file format, got 5 of 21 outside checks right and never opened its documentation (26 Dec 2026).
 */

const MAX_LOOKUPS = 5;
const PAGES = 3;
const FETCH_CHARS = 24_000;
/** Kept of one page, and of all of them together: enough for the part that decides, a small share of any model's window. */
const PAGE_CHARS = 8_000;
const ALL_CHARS = 60_000;

interface Lookup { subject: string; query: string; needed: string }

const LOOKUPS_TOOL: ToolSpec = {
  name: 'things_to_look_up',
  description: 'Outside facts this work depends on.',
  inputSchema: {
    type: 'object',
    properties: {
      lookups: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            subject: { type: 'string', description: 'The public format, protocol, standard or API.' },
            query: { type: 'string', description: 'A web search that finds its reference documentation for this part. Public names only: nothing about this project or the person.' },
            needed: { type: 'string', description: 'What has to be known exactly, for the cases the request names.' },
          },
          required: ['subject', 'query', 'needed'],
        },
      },
    },
    required: ['lookups'],
  },
};

const LOOKUPS_SYSTEM = `Before a programmer starts, list what has to be looked up because it is decided outside the project: the exact form of a public file format, protocol, standard or API that the work reads or writes.
- One entry for each part that has its own documentation page. The hardest and least known parts first, at most ${MAX_LOOKUPS}.
- Leave out programming languages, their standard libraries, common tools, and anything the project's own code already settles.
- Return an empty list when the work depends on nothing like that. Most work does not.
Call things_to_look_up once.`;

function lookupsIn(input: Record<string, unknown>): Lookup[] | null {
  if (!Array.isArray(input.lookups)) return null;
  return (input.lookups as Array<Record<string, unknown>>)
    .map((row) => ({ subject: String(row?.subject ?? '').trim(), query: String(row?.query ?? '').trim().slice(0, 300), needed: String(row?.needed ?? '').trim().slice(0, 800) }))
    .filter((row) => row.subject && row.query)
    .slice(0, MAX_LOOKUPS);
}

/** A documentation page as plain reading text: links keep their words, pictures and menus (lines that are only links) go. */
export function readable(page: string): string {
  return page
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .split('\n')
    .filter((line) => !/^\s*(?:[*+-]\s*)?(?:\*\*)?\[[^\]]*\]\([^)]*\)(?:\*\*)?\s*$/.test(line) || /<|&lt;/.test(line))
    .join('\n')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The documentation the request depends on, word for word, with its addresses. Empty when it depends on none, or none was found. The
 * pages are not summarised: two attempts at notes invented values and put elements in the wrong order, and notes are obeyed.
 */
export async function lookUpReference(input: Ask & { request: string; search?: typeof searchWeb; say?: (title: string) => unknown }): Promise<string> {
  const search = input.search ?? searchWeb;
  const lookups = (await ask(input, LOOKUPS_SYSTEM, `The request:\n${input.request}`, LOOKUPS_TOOL, lookupsIn)) ?? [];
  if (!lookups.length) return '';
  await input.say?.(`Looking up ${Array.from(new Set(lookups.map((item) => item.subject))).slice(0, 3).join(', ')}`);
  const found = await Promise.all(lookups.map(async (item) => {
    try {
      return (await search({ query: item.query, numResults: 5, contents: 'text', readTop: PAGES, readMaxChars: FETCH_CHARS }, { signal: input.signal })).results.slice(0, PAGES);
    } catch (error) {
      if (input.signal?.aborted) throw error;
      return [];
    }
  }));
  const pages = new Map<string, string>();
  // The best page of every look-up first, so a cut takes the least likely ones.
  for (let rank = 0; rank < PAGES; rank += 1) {
    for (const results of found) {
      const page = results[rank];
      const text = page && readable(page.page?.content ?? page.text ?? '');
      if (page && text && text.length > 200 && !pages.has(page.url)) pages.set(page.url, text.length > PAGE_CHARS ? `${text.slice(0, PAGE_CHARS)}\n[The rest of this page is at its address.]` : text);
    }
  }
  let size = 0;
  return Array.from(pages, ([url, text]) => `<page url="${url}">\n${text}\n</page>`).filter((page) => (size += page.length) <= ALL_CHARS).join('\n\n');
}
