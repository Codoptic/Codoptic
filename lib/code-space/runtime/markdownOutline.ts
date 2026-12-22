/**
 * The outline of a markdown file written over several replies (long-write mode), and the headings it repeats.
 *
 * Re-bench sys15: the first reply of SPEC.md held a whole condensed spec and was cut off at its end; told to continue
 * from where the file stopped, the model began a second, longer copy from section 2. The file kept both, they
 * disagreed, and the fact-checkers, each given one part, fixed one copy only. A repeated heading is markdownlint's
 * MD024; the continuation shows what is already written, and the finish names what is there twice.
 */

const MARKDOWN = /\.(?:md|markdown|mdx)$/i;

export interface Heading {
  line: number;
  level: number;
  text: string;
}

export function isMarkdownPath(file: string): boolean {
  return MARKDOWN.test(file);
}

/** ATX headings up to `maxLevel`, outside fenced code blocks, with 1-based line numbers. */
export function markdownHeadings(text: string, maxLevel = 3): Heading[] {
  const headings: Heading[] = [];
  let fence: string | null = null;
  text.split('\n').forEach((raw, index) => {
    const line = raw.replace(/\r$/, '');
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker[0]!.repeat(marker.length);
      else if (marker.startsWith(fence)) fence = null;
      return;
    }
    if (fence) return;
    const match = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!match || match[1]!.length > maxLevel) return;
    headings.push({ line: index + 1, level: match[1]!.length, text: match[2]! });
  });
  return headings;
}

/** Headings of the same level and text that occur more than once, each with every line it is on. */
export function repeatedHeadings(text: string, maxLevel = 2): Array<{ heading: string; lines: number[] }> {
  const seen = new Map<string, number[]>();
  for (const heading of markdownHeadings(text, maxLevel)) {
    const key = `${'#'.repeat(heading.level)} ${heading.text}`;
    seen.set(key, [...(seen.get(key) ?? []), heading.line]);
  }
  return Array.from(seen, ([heading, lines]) => ({ heading, lines })).filter((entry) => entry.lines.length > 1);
}

/** A short outline (top two levels) for a continuation message, or '' when the file has no headings. */
export function outlineNote(text: string, limit = 40): string {
  const headings = markdownHeadings(text, 2);
  if (!headings.length) return '';
  const shown = headings.slice(-limit).map((heading) => `${heading.line}: ${'#'.repeat(heading.level)} ${heading.text}`);
  const skipped = headings.length - shown.length;
  return `Its headings so far${skipped ? ` (the last ${shown.length} of ${headings.length})` : ''}:\n${shown.join('\n')}`;
}

/** A note for the finished file naming headings that occur twice, or '' when none does. */
export function repeatedHeadingsNote(file: string, text: string): string {
  const repeated = repeatedHeadings(text);
  if (!repeated.length) return '';
  const list = repeated.slice(0, 12).map((entry) => `${entry.heading} (lines ${entry.lines.join(', ')})`).join('; ');
  return ` ${file} has these headings more than once: ${list}. If a later reply started the document again, keep one copy of each section (the more complete and correct one) and remove the other with edit_file.`;
}
