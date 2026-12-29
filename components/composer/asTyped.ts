/**
 * Remark plugins for text a person or a model wrote, so the page shows it as it was typed.
 *
 * - Raw HTML is never an element unless its tag is on the allow-list in lib/markdown/html.ts; everything else is characters.
 * - A person's own words keep their line breaks: a single Enter is a new line, not a space.
 * - Stars between two letters or digits are arithmetic or globs, not emphasis (see lib/markdown/literal.ts).
 */
import { keepIntrawordStarsLiteral } from '@/lib/markdown/literal';
import { transformHtml } from '@/lib/markdown/html';

/** Allowed HTML and characters for other tags, for every rendered message. */
export const remarkHtmlAsText = () => (tree: unknown) => transformHtml(tree, false);

/** A person's own words: as remarkHtmlAsText, and each line break they typed stays a line break. */
export const remarkAsTyped = () => (tree: unknown) => transformHtml(tree, true);

/** Stars between words stay as typed. Needs the source, which remark hands to every plugin as the file. */
export const remarkLiteralIntraword = () => (tree: unknown, file: { value: unknown }) => keepIntrawordStarsLiteral(tree as never, String(file.value));
