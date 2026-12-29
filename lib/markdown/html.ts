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

/** Pairs opening and closing tags; an unpaired tag is its characters. */
function group(tokens: Token[], blockParent: boolean): Node[] {
  const out: Node[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.kind === 'node') {
      out.push(token.node);
    } else if (token.kind === 'text') {
      out.push({ type: 'text', value: token.value });
    } else if (token.kind === 'void') {
      out.push({ type: 'break' });
    } else if (token.kind === 'open') {
      let depth = 0;
      let close = -1;
      for (let j = i + 1; j < tokens.length; j += 1) {
        const other = tokens[j]!;
        if (other.kind === 'open' && other.name === token.name) depth += 1;
        if (other.kind === 'close' && other.name === token.name) {
          if (depth === 0) {
            close = j;
            break;
          }
          depth -= 1;
        }
      }
      if (close < 0) {
        out.push({ type: 'text', value: token.raw });
      } else {
        const children = group(tokens.slice(i + 1, close), blockParent);
        out.push({ type: 'htmlElement', data: { hName: token.name }, children });
        i = close;
      }
    } else {
      out.push({ type: 'text', value: token.raw });
    }
  }
  return out;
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
