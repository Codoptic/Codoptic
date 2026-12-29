/**
 * Remark plugins for text a person or a model wrote, so the page shows it as it was typed.
 *
 * - Raw HTML is never an element here: `Array<string>` or `<div>` stays as characters. A line break tag is the one
 *   exception, and becomes a line break.
 * - A person's own words keep their line breaks: a single Enter is a new line, not a space.
 * - Stars between two letters or digits are arithmetic or globs, not emphasis (see lib/markdown/literal.ts).
 */
import { keepIntrawordStarsLiteral } from '@/lib/markdown/literal';

interface MdNode { type: string; value?: string; children?: MdNode[]; position?: { start: { offset?: number }; end: { offset?: number } } }

const INLINE_PARENTS = new Set(['paragraph', 'heading', 'emphasis', 'strong', 'delete', 'link', 'tableCell']);
const LINE_BREAK_TAG = /^<br\s*\/?>$/i;

function walk(node: MdNode, softBreaks: boolean): void {
  if (!node.children) return;
  node.children = node.children.flatMap((child): MdNode[] => {
    if (child.type === 'html') {
      if (LINE_BREAK_TAG.test(child.value ?? '') && INLINE_PARENTS.has(node.type)) return [{ type: 'break' }];
      const text = { type: 'text', value: child.value ?? '' };
      return INLINE_PARENTS.has(node.type) ? [text] : [{ type: 'paragraph', children: [text] }];
    }
    if (softBreaks && child.type === 'text' && child.value?.includes('\n') && INLINE_PARENTS.has(node.type)) {
      return child.value.split('\n').flatMap((line, index) => (index ? [{ type: 'break' }, { type: 'text', value: line }] : [{ type: 'text', value: line }]));
    }
    walk(child, softBreaks);
    return [child];
  });
}

/** Raw HTML is shown as characters, and line break tags become line breaks. Used by every rendered message. */
export const remarkHtmlAsText = () => (tree: unknown) => walk(tree as MdNode, false);

/** A person's own words: as remarkHtmlAsText, and each line break they typed stays a line break. */
export const remarkAsTyped = () => (tree: unknown) => walk(tree as MdNode, true);

/** Stars between words stay as typed. Needs the source, which remark hands to every plugin as the file. */
export const remarkLiteralIntraword = () => (tree: unknown, file: { value: unknown }) => keepIntrawordStarsLiteral(tree as never, String(file.value));
