import { defaultSchema, type Options as SanitizeOptions } from 'rehype-sanitize';

/**
 * Raw HTML in Markdown, without rehype-raw. Nothing a model or a person writes becomes an element of the page unless its
 * tag is on the allow-list below, with no attributes. Every other tag stays as the characters typed. The allowed tags are
 * kept as `htmlElement` nodes whose tag name is set in `data.hName`, so the renderer and the outbound converters can draw
 * them, or fall back to their words.
 *
 * An opening tag with no closing tag yet (common while a reply streams) stays as characters, so the layout never breaks.
 */

interface Node {
  type: string;
  value?: string;
  children?: Node[];
  data?: Record<string, unknown>;
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** rehype-sanitize's own list, plus the two allowed tags it leaves out. No attributes beyond its defaults are added. */
export const htmlSanitizeSchema: SanitizeOptions = { ...defaultSchema, tagNames: [...(defaultSchema.tagNames ?? []), 'mark', 'u'] };

export const ALLOWED_HTML_TAGS = ['kbd', 'sub', 'sup', 'br', 'details', 'summary', 'b', 'i', 'u', 's', 'mark'] as const;
const INLINE_TAGS = new Set(['kbd', 'sub', 'sup', 'b', 'i', 'u', 's', 'mark']);
const INLINE_PARENTS = new Set(['paragraph', 'heading', 'emphasis', 'strong', 'delete', 'link', 'tableCell', 'htmlElement']);
const TAG = new RegExp(`<(/?)(${ALLOWED_HTML_TAGS.join('|')})\\s*(/?)>`, 'gi');

type Token =
  | { kind: 'node'; node: Node }
  | { kind: 'text'; value: string }
  | { kind: 'open' | 'close' | 'void'; name: string; raw: string };

/** An html node broken into its allowed tags and the text between them. */
function tokensOf(value: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  for (const match of value.matchAll(TAG)) {
    if (match.index > last) tokens.push({ kind: 'text', value: value.slice(last, match.index) });
    const name = match[2]!.toLowerCase();
    const raw = match[0];
    if (name === 'br') tokens.push({ kind: 'void', name, raw });
    else tokens.push({ kind: match[1] ? 'close' : 'open', name, raw });
    last = match.index + raw.length;
  }
  if (last < value.length) tokens.push({ kind: 'text', value: value.slice(last) });
  return tokens;
}

/** Deeper nesting than this is shown as characters: it bounds the recursion, and no answer nests tags this deep. */
const MAX_DEPTH = 64;

/**
 * For each opening tag, the index of its closing tag, or -1. One pass, with a stack per tag name, so the cost grows with
 * the length of the text and not with its square. A close with no open is left unpaired.
 */
function matchTags(tokens: Token[]): Int32Array {
  const match = new Int32Array(tokens.length).fill(-1);
  const open = new Map<string, number[]>();
  tokens.forEach((token, index) => {
    if (token.kind === 'open') {
      const stack = open.get(token.name) ?? [];
      stack.push(index);
      open.set(token.name, stack);
    } else if (token.kind === 'close') {
      const opened = open.get(token.name)?.pop();
      if (opened !== undefined) match[opened] = index;
    }
  });
  return match;
}

/** Builds the nodes of tokens[start, end). An opening tag whose close lies outside this range is its characters. */
function build(tokens: Token[], match: Int32Array, start: number, end: number, depth: number): Node[] {
  const out: Node[] = [];
  for (let i = start; i < end; i += 1) {
    const token = tokens[i]!;
    if (token.kind === 'node') out.push(token.node);
    else if (token.kind === 'text') out.push({ type: 'text', value: token.value });
    else if (token.kind === 'void') out.push({ type: 'break' });
    else if (token.kind === 'open' && match[i]! >= 0 && match[i]! < end && depth < MAX_DEPTH) {
      out.push({ type: 'htmlElement', data: { hName: token.name }, children: build(tokens, match, i + 1, match[i]!, depth + 1) });
      i = match[i]!;
    } else {
      out.push({ type: 'text', value: token.raw });
    }
  }
  return out;
}

function group(tokens: Token[], _blockParent: boolean): Node[] {
  return build(tokens, matchTags(tokens), 0, tokens.length, 0);
}

/** Inline allowed elements, text and breaks, collected into paragraphs where the parent holds blocks. */
function paragraphs(nodes: Node[]): Node[] {
  const out: Node[] = [];
  let run: Node[] = [];
  const flush = () => {
    if (run.some((n) => n.type !== 'text' || (n.value ?? '').trim() !== '')) out.push({ type: 'paragraph', children: run });
    else out.push(...run);
    run = [];
  };
  for (const node of nodes) {
    const inline = node.type === 'text' || node.type === 'break' || (node.type === 'htmlElement' && INLINE_TAGS.has(String(node.data?.hName)));
    if (inline) run.push(node);
    else {
      flush();
      out.push(node);
    }
  }
  flush();
  return out;
}

/** Words of a person's own text keep a line break they typed, when `softBreaks` is set. */
function splitLines(nodes: Node[]): Node[] {
  return nodes.flatMap((node) => {
    if (node.type !== 'text' || !node.value?.includes('\n')) return [node];
    return node.value.split('\n').flatMap((line, index) => (index ? [{ type: 'break' }, { type: 'text', value: line }] : [{ type: 'text', value: line }]));
  });
}

/** Rewrites a parsed Markdown tree in place: allowed HTML becomes elements, all other HTML becomes characters. */
export function transformHtml(tree: unknown, softBreaks = false): void {
  const walk = (node: Node): void => {
    if (!node.children) return;
    for (const child of node.children) walk(child);
    const blockParent = !INLINE_PARENTS.has(node.type);
    const tokens: Token[] = node.children.flatMap((child): Token[] => {
      if (child.type !== 'html') return [{ kind: 'node', node: child }];
      return tokensOf(child.value ?? '');
    });
    let nodes = group(tokens, blockParent);
    if (softBreaks && !blockParent) nodes = splitLines(nodes);
    node.children = blockParent ? paragraphs(nodes) : nodes;
  };
  walk(tree as Node);
}
