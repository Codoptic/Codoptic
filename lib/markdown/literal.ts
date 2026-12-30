/**
 * Two rules that CommonMark gets wrong for chat text, shared by the in-app renderer and the outbound converters.
 *
 * - A star between two letters or digits is a multiplication, not emphasis: `2*3*4` stays `2*3*4`. CommonMark allows
 *   intraword `*` emphasis, but people write it far more often as arithmetic or a glob than as styling.
 * - A tilde is "about" far more often than it is strike-through, so only a double tilde strikes.
 * - A Python dunder name such as `__init__` is a name, not bold: it stays as typed.
 */
import type { Nodes, PhrasingContent } from 'mdast';

/** A letter or digit of a script that puts spaces between its words. */
const WORD = /^(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}])[\p{L}\p{N}]$/u;

/** A dunder name: two underscores, a word, two underscores. */
const DUNDER = /^__[A-Za-z][A-Za-z0-9]*__$/;

/** Replaces emphasis or strong nodes whose stars sit inside a word, or that are a dunder name, with the characters as typed. Mutates `tree`. */
export function keepIntrawordStarsLiteral(tree: Nodes, source: string): void {
  const rewrite = (node: Nodes): void => {
    if (!('children' in node)) return;
    const parent = node as unknown as { children: Nodes[] };
    parent.children = parent.children.map((child): Nodes => {
      rewrite(child);
      if (child.type !== 'emphasis' && child.type !== 'strong') return child;
      const start = child.position?.start.offset;
      const end = child.position?.end.offset;
      if (start === undefined || end === undefined) return child;
      if (child.type === 'strong' && DUNDER.test(source.slice(start, end))) return { type: 'text', value: source.slice(start, end) } as PhrasingContent as Nodes;
      if (source[start] !== '*') return child;
      const before = source[start - 1] ?? '';
      const after = source[end] ?? '';
      if (!WORD.test(before) || !WORD.test(after)) return child;
      return { type: 'text', value: source.slice(start, end) } as PhrasingContent as Nodes;
    });
  };
  rewrite(tree);
}
