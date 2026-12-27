import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Documents a request names ("rebuild this from SPEC.md"), read so that what they demand can be checked too. */

const PROSE = /\.(?:md|mdx|markdown|txt|rst|adoc)$/i;
/** The most of the named documents one question carries. */
export const SPEC_CHARS = 200_000;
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

/** The documents as one text. Too long, it keeps the parts that name what the code offers, in their order. */
export function specText(documents: NamedDocument[], interfaces: string, max = SPEC_CHARS): string {
  const whole = documents.map((item) => `<document path="${item.path}">\n${item.text}\n</document>`).join('\n\n');
  if (whole.length <= max) return whole;
  const names = new Set(interfaces.match(/[A-Za-z_$][\w$]{3,}/g) ?? []);
  const parts = documents.flatMap((item) => item.text.split(/\n(?=#{1,4} )/)).map((text, index) => ({ text, index, hits: new Set((text.match(/[A-Za-z_$][\w$]{3,}/g) ?? []).filter((word) => names.has(word))).size }));
  const kept: typeof parts = [];
  let size = 0;
  for (const part of [...parts].sort((a, b) => b.hits - a.hits || a.index - b.index)) {
    if (size + part.text.length > max) continue;
    kept.push(part);
    size += part.text.length;
  }
  return kept.sort((a, b) => a.index - b.index).map((part) => part.text).join('\n');
}

const letters = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The part of the documents a demand was quoted from, for someone who has to judge that demand alone. */
export function passageOf(spec: string, asked: string | undefined): string | undefined {
  const quote = letters(asked ?? '');
  if (!spec || quote.length < 6) return undefined;
  const part = spec.replace(/^<\/?document\b.*>$/gm, '').split(/\n(?=#{1,4} )/).find((text) => letters(text).includes(quote));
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
