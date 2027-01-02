import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Documents a request names ("rebuild this from SPEC.md"), read so that what they demand can be checked too. */

const PROSE = /\.(?:md|mdx|markdown|txt|rst|adoc)$/i;
/** The most of a document shown beside one point. */
const PASSAGE_CHARS = 3_000;

export interface NamedDocument { path: string; text: string }

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Prose files of the project that the request names by path or by file name. One the run wrote is left out: it says what the author
 * decided, not what was asked. One the run only changed is read as it was before.
 */
export async function namedDocuments(input: { root: string; request: string; projectFiles: string[]; written?: ReadonlySet<string>; before?: (file: string) => string | null | undefined }): Promise<NamedDocument[]> {
  const asked = input.request.replace(/<earlier>[\s\S]*?<\/earlier>/g, '');
  const named = input.projectFiles.filter((file) => PROSE.test(file) && new RegExp(`(?:^|[^\\w./-])(?:\\./)?(?:${escaped(file)}|${escaped(path.basename(file))})(?![\\w/-])`, 'i').test(asked));
  const read = await Promise.all(named.slice(0, 6).map(async (file) => {
    const earlier = input.written?.has(file) ? input.before?.(file) ?? null : undefined;
    const text = earlier === undefined ? await fs.readFile(path.join(input.root, file), 'utf8').catch(() => null) : earlier;
    return text?.trim() ? { path: file, text } : null;
  }));
  return read.filter((item): item is NamedDocument => item !== null);
}

/** One question reads about this much of a document. Given 139,000 characters at once, a model listed the constants and stopped. */
const PART_CHARS = 9_000;
const MOST_PARTS = 14;

/** The names the code offers, from its interface. */
export function offeredNames(interfaces: string): string[] {
  return Array.from(new Set(Array.from(interfaces.matchAll(/\b(?:export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum)|def|class)\s+([A-Za-z_$][\w$]*)/g), (match) => match[1]!)));
}

/**
 * The documents in parts, each read on its own. Only sections that name something the code offers, when that is known: the ones that
 * name the most come first when there are too many, and the parts keep their order.
 */
export function documentParts(documents: NamedDocument[], names: string[]): string[] {
  const known = names.filter((name) => name.length > 2).map((name) => new RegExp(`(?<![\\w$])${escaped(name)}(?![\\w$])`));
  const sections = documents.flatMap((item) => item.text.split(/\n(?=#{1,6} )/)).flatMap((section) => {
    if (section.length <= PART_CHARS) return [section];
    // A long section is cut between lines, and each piece keeps its heading.
    const [heading = '', ...lines] = section.split('\n');
    const pieces: string[] = [];
    let piece = heading;
    for (const line of lines) {
      if (piece.length + line.length > PART_CHARS && piece !== heading) {
        pieces.push(piece);
        piece = heading;
      }
      piece += `\n${line}`;
    }
    return [...pieces, piece];
  });
  const kept = sections.map((text) => ({ text, hits: known.filter((name) => name.test(text)).length })).filter((item) => item.text.trim() && (!known.length || item.hits));
  const parts: Array<{ text: string; hits: number }> = [];
  for (const item of kept) {
    const last = parts.at(-1);
    if (last && last.text.length + item.text.length <= PART_CHARS) {
      last.text += `\n${item.text}`;
      last.hits += item.hits;
    } else parts.push({ ...item });
  }
  const chosen = new Set([...parts].sort((a, b) => b.hits - a.hits).slice(0, MOST_PARTS));
  return parts.filter((part) => chosen.has(part)).map((part) => part.text);
}

const letters = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The section that describes one name: how it is called and what goes where. */
export function definitionOf(documents: NamedDocument[], name: string): string | undefined {
  const heading = new RegExp(`^#{1,6} .*(?<![\\w$])${escaped(name)}(?![\\w$])`);
  const headed = documents.flatMap((item) => item.text.split(/\n(?=#{1,6} )/)).find((section) => heading.test(section))?.trim().slice(0, PASSAGE_CHARS);
  return headed ?? documents.map((item) => introducedIn(item.text, name)).find(Boolean);
}

/**
 * The list item or table row that introduces a name ("- `readSize(text)`: trims and lower-cases. Anything else becomes `medium`."),
 * with what is indented under it. Without it a reader had one sentence from elsewhere in the document, and right code was called wrong four
 * times and then broken to please it (2 January 2027).
 */
function introducedIn(text: string, name: string): string | undefined {
  const lines = text.split('\n');
  const starts = new RegExp(`^\\s*(?:[-*+]\\s+|\\d+[.)]\\s+|\\|\\s*)(?:\\*\\*)?\`(?:(?:export|default|async|function|def|func|const)\\s+)*${escaped(name)}(?![\\w$])`);
  const at = lines.findIndex((line) => starts.test(line));
  if (at < 0) return undefined;
  const depth = /^\s*/.exec(lines[at]!)![0].length;
  let to = at + 1;
  while (to < lines.length && lines[to]!.trim() && /^\s*/.exec(lines[to]!)![0].length > depth) to += 1;
  return lines.slice(at, to).join('\n').trim().slice(0, PASSAGE_CHARS);
}

/** The most sections one point is given: it is about one call, or a few. */
const DEFINITIONS_OF_A_POINT = 3;

/** What the documents say about each thing a text names as code: every section headed by one of its words. */
export function definitionsIn(documents: NamedDocument[], text: string): string | undefined {
  const words = [...new Set(text.match(/[A-Za-z_$][\w$]{2,}/g) ?? [])];
  // Headed "### `roundToHalf(value)`": the word stands as code there. "Rules" and "Scoring" are headings too, and define no call.
  const isCode = (section: string, word: string) => new RegExp(`(?:\`[^\`\\n]*(?<![\\w$])${escaped(word)}(?![\\w$])|(?<![\\w$])${escaped(word)}\\s*\\()`).test(section.split('\n', 1)[0]!);
  const found = words.flatMap((word) => {
    const section = definitionOf(documents, word);
    return section && isCode(section, word) ? [section] : [];
  });
  return [...new Set(found)].slice(0, DEFINITIONS_OF_A_POINT).join('\n\n') || undefined;
}

/** The part of the documents a demand was quoted from, for someone who has to judge that demand alone. */
export function passageOf(spec: string, asked: string | undefined): string | undefined {
  const quote = letters(asked ?? '');
  if (!spec || quote.length < 6) return undefined;
  const part = spec.split(/\n(?=#{1,6} )/).find((text) => letters(text).includes(quote));
  if (!part || part.length <= PASSAGE_CHARS) return part?.trim();
  // The lines around the quote: the longest run of its own words found in one line marks the place.
  const lines = part.split('\n');
  let at = lines.findIndex((line) => letters(line).includes(quote.slice(0, 24)));
  if (at < 0) at = 0;
  let from = at;
  let to = at + 1;
  let size = lines[at]!.length;
  while (from > 0 || to < lines.length) {
    const next = from > 0 && (to >= lines.length || at - from <= to - at) ? lines[(from -= 1)]! : lines[(to += 1) - 1]!;
    if ((size += next.length + 1) > PASSAGE_CHARS) break;
  }
  return lines.slice(from, to).join('\n').trim().slice(0, PASSAGE_CHARS * 2);
}
