/**
 * A remark plugin for a person's own words: `Array<string>` or `<div>` is text they typed, and Markdown would otherwise
 * read it as HTML and the page would leave it out. It is shown as characters and never becomes an element.
 */
interface MdNode { type: string; value?: string; children?: MdNode[] }

const INLINE_PARENTS = new Set(['paragraph', 'heading', 'emphasis', 'strong', 'delete', 'link', 'tableCell']);

function walk(node: MdNode): void {
  if (!node.children) return;
  node.children = node.children.map((child) => {
    if (child.type !== 'html') {
      walk(child);
      return child;
    }
    const text = { type: 'text', value: child.value ?? '' };
    return INLINE_PARENTS.has(node.type) ? text : { type: 'paragraph', children: [text] };
  });
}

export const remarkAsTyped = () => (tree: unknown) => walk(tree as MdNode);
