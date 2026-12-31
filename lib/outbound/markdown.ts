/**
 * The Markdown of a message that leaves Codoptic (email, Telegram), read by a real parser, and its plain-words form. The HTML
 * (email.ts) and Telegram (telegram.ts) forms are drawn from the same tree. Secrets are removed by the callers beforehand.
 */
import type { Definition, Link, Nodes, PhrasingContent, Root, RootContent, Table } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { keepIntrawordStarsLiteral } from '@/lib/markdown/literal';
import { transformHtml } from '@/lib/markdown/html';
import { markdownParts } from '@/lib/markdown/bounds';
import { redactSecretText } from '@/lib/security/secrets';

// One tilde means "about" far more often than it means struck out.
const parser = unified().use(remarkParse).use(remarkGfm, { singleTilde: false });
/** The drawing functions call themselves, so anything nested deeper than this is sent as written. */
const MAX_DEPTH = 50;

export const MERMAID_LABEL = 'Mermaid diagram (source)';

/** A line opening dozens of quotes or lists. The parser takes seconds over thousands of them before it gives up. */
const PILED_UP = new RegExp(`^(?:[ \\t]*(?:>|[-+*][ \\t]|\\d{1,9}[.)][ \\t])){${MAX_DEPTH}}`, 'm');

/** The Markdown of each part, parsed on its own, with the message position where that part begins. Plain parts have none. */
export function parseParts(source: string): Array<{ start: number; tree: Root }> {
  return markdownParts(source).flatMap((part) => (part.kind === 'plain' ? [] : [{ start: part.start, tree: parser.parse(part.text) }]));
}

/**
 * Never fails: text the parser cannot take is one paragraph of itself. A long message is parsed in parts (lib/markdown/bounds.ts),
 * so the cost stays bounded; a part too costly to parse is one paragraph of its own words, never dropped.
 */
export function parseMarkdown(source: string): Root {
  try {
    const children: RootContent[] = [];
    for (const part of markdownParts(source)) {
      if (part.kind === 'plain') {
        children.push({ type: 'paragraph', children: [{ type: 'text', value: part.text }] });
        continue;
      }
      // Only the block too deep to read is shown as its words; the rest of the message keeps its formatting.
      try {
        if (PILED_UP.test(part.text)) throw new Error('Nested too deeply.');
        const tree = parser.parse(part.text);
        keepIntrawordStarsLiteral(tree, part.text);
        children.push(...normalise(tree, part.text).children);
      } catch {
        children.push({ type: 'paragraph', children: [{ type: 'text', value: part.text }] });
      }
    }
    const root: Root = { type: 'root', children };
    transformHtml(root, false);
    wrapDetails(root as unknown as Element);
    return root;
  } catch {
    return { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: source }] }] };
  }
}

const DETAILS_BLOCKS = new Set(['details', 'summary']);

/** The text of a details or summary element is wrapped in paragraphs, as a block is, so every converter reads all of it. */
interface Element { type: string; data?: { hName?: unknown }; children?: Element[] }

/** The allow-listed html elements are not in the mdast types, so they are read here as plain nodes. */
function wrapDetails(node: Element): void {
  if (!node.children) return;
  for (const child of node.children) wrapDetails(child);
  if (node.type !== 'htmlElement' || !DETAILS_BLOCKS.has(String(node.data?.hName))) return;
  const out: Element[] = [];
  let run: Element[] = [];
  const flush = () => {
    if (run.length) out.push({ type: 'paragraph', children: run });
    run = [];
  };
  for (const child of node.children) {
    const inline = child.type === 'text' || child.type === 'break' || (child.type === 'htmlElement' && !DETAILS_BLOCKS.has(String(child.data?.hName)));
    if (inline) run.push(child);
    else {
      flush();
      out.push(child);
    }
  }
  flush();
  node.children = out;
}

/** References become ordinary links and footnotes become words, so nothing written is dropped when drawn. */
function normalise(tree: Root, source: string): Root {
  const definitions = new Map<string, Definition>();
  const referenced = new Set<string>();
  const collect = (node: Nodes, depth: number): void => {
    if (depth > MAX_DEPTH) throw new Error('Nested too deeply.');
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if (node.type === 'linkReference' || node.type === 'imageReference') referenced.add(node.identifier);
    if ('children' in node) for (const child of node.children) collect(child, depth + 1);
  };
  collect(tree, 0);

  const words = (value: string): RootContent => ({ type: 'paragraph', children: [{ type: 'text', value }] });
  const rewrite = (node: Nodes): Nodes[] => {
    if (node.type === 'linkReference') return rewrite({ type: 'link', url: definitions.get(node.identifier)?.url ?? '', children: node.children });
    if (node.type === 'imageReference') return [{ type: 'image', url: definitions.get(node.identifier)?.url ?? '', alt: node.alt }];
    if (node.type === 'footnoteReference') return [{ type: 'text', value: `[${node.label ?? node.identifier}]` }];
    // A line such as "[error]: ENOENT" reads as a definition. One that nothing points at is still part of the message.
    if (node.type === 'definition') return referenced.has(node.identifier) && definitions.get(node.identifier) === node ? [] : [words(`[${node.label ?? node.identifier}]: ${node.url}`)];
    if (node.type === 'footnoteDefinition') return [words(`[${node.label ?? node.identifier}]:`), ...node.children.flatMap(rewrite)] as Nodes[];
    // __init__ is a Python name, not bold.
    if (node.type === 'strong' && source.startsWith('__', node.position?.start.offset) && node.children.length === 1 && node.children[0]!.type === 'text' && /^\w+$/.test(node.children[0]!.value)) {
      return [{ type: 'text', value: `__${node.children[0]!.value}__` }];
    }
    if ('children' in node) return [{ ...node, children: node.children.flatMap(rewrite) } as Nodes];
    return [node];
  };
  return rewrite(tree)[0] as Root;
}

/** The address as a link may carry it, or null when it is not an absolute address of one of these kinds. */
export function linkAddress(url: string, protocols: readonly string[] = ['http:', 'https:', 'mailto:']): URL | null {
  try {
    const parsed = new URL(url);
    return protocols.includes(parsed.protocol) ? parsed : null;
  } catch {
    return null;
  }
}

/** A link in words: the address follows the label unless the label already says it. */
export function linkWords(label: string, url: string): string {
  const address = url.replace(/^mailto:/i, '');
  if (!address) return label;
  if (!label) return address;
  return label === url || label === address || `http://${label}` === url ? label : `${label} (${address})`;
}

export const imageWords = (alt: string | null | undefined) => (alt ? `[image: ${alt}]` : '[image]');

/** A table as lined-up columns, for places with a fixed-width letter. */
/** Columns a text takes in a fixed-width letter: a wide character such as CJK or an emoji takes two. */
const WIDE = /\p{Extended_Pictographic}|[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/u;
export const displayWidth = (text: string): number => Array.from(text).reduce((width, char) => width + (WIDE.test(char) ? 2 : 1), 0);

export function tableText(table: Table, cell: (nodes: PhrasingContent[]) => string): string {
  const rows = table.children.map((row) => row.children.map((one) => cell(one.children).replace(/\n/g, ' ')));
  const long = displayWidth;
  const widths = rows[0]!.map((_, column) => rows.reduce((most, row) => Math.max(most, long(row[column] ?? '')), 1));
  const line = (row: string[]) => widths.map((width, column) => {
    const text = row[column] ?? '';
    const space = ' '.repeat(width - long(text));
    const align = table.align?.[column];
    return align === 'right' ? space + text : align === 'center' ? space.slice(0, space.length >> 1) + text + space.slice(space.length >> 1) : text + space;
  }).join(' | ').trimEnd();
  const rule = widths.map((width, column) => '-'.repeat(width + (column > 0 ? 1 : 0) + (column < widths.length - 1 ? 1 : 0))).join('|');
  return [line(rows[0]!), rule, ...rows.slice(1).map(line)].join('\n');
}

const prefix = (text: string, mark: string) => text.split('\n').map((line) => (line ? `${mark}${line}` : mark.trimEnd())).join('\n');

export function plainInline(nodes: PhrasingContent[]): string {
  return nodes.map((node) => {
    switch (node.type) {
      case 'text': case 'inlineCode': case 'html': return node.value;
      case 'break': return '\n';
      // Losing the strike would turn "no longer" into "still".
      case 'delete': return `~~${plainInline(node.children)}~~`;
      case 'link': return linkWords(plainInline(node.children), (node as Link).url);
      case 'image': return imageWords(node.alt);
      default: return 'children' in node ? plainInline(node.children) : '';
    }
  }).join('');
}

/** How a table is written: lined-up columns for a fixed-width letter, or one line per row for a phone. */
type Tables = (table: Table) => string;
const aligned: Tables = (table) => tableText(table, plainInline);

function plainBlock(node: RootContent, tables: Tables): string {
  switch (node.type) {
    case 'paragraph': case 'heading': return plainInline(node.children);
    case 'blockquote': return prefix(plainBlocks(node.children, tables), '> ');
    case 'code': return `${node.lang === 'mermaid' ? `${MERMAID_LABEL}:\n` : ''}${prefix(node.value, '    ')}`;
    case 'list': return node.children.map((item, index) => {
      const mark = node.ordered ? `${(node.start ?? 1) + index}. ` : '- ';
      const check = item.checked === true ? '[x] ' : item.checked === false ? '[ ] ' : '';
      const body = check + item.children.map((child) => plainBlock(child, tables)).join(item.spread ? '\n\n' : '\n');
      return mark + body.replace(/\n(?!\n)/g, `\n${' '.repeat(mark.length)}`);
    }).join(node.spread ? '\n\n' : '\n');
    case 'table': return tables(node);
    case 'thematicBreak': return '----------';
    case 'html': return node.value;
    default: return 'children' in node ? plainBlocks(node.children as RootContent[], tables) : '';
  }
}

const plainBlocks = (nodes: RootContent[], tables: Tables) => nodes.map((node) => plainBlock(node, tables)).join('\n\n');

/** The words without their Markdown marks, readable as they are. */
export function plainText(source: string): string {
  return plainBlocks(parseMarkdown(source).children, aligned) || source;
}

/** A table row as "name: value", the first row naming the columns. */
const tableLines: Tables = (table) => {
  const [head, ...rows] = table.children.map((row) => row.children.map((cell) => plainInline(cell.children).replace(/\n/g, ' ')));
  return (rows.length ? rows : [head!]).map((row) => row.map((value, column) => (rows.length && head![column] ? `${head![column]}: ${value}` : value)).join(', ')).join('\n');
};

/**
 * The words for a phone notification: Markdown read, its marks removed, and each table row as "name: value". Secrets are
 * removed before the Markdown is read and again after, so no mark can hide one.
 */
export function phoneText(source: string): string {
  const clean = redactSecretText(source);
  return redactSecretText(plainBlocks(parseMarkdown(clean).children, tableLines) || clean);
}

/** Text cut into pieces of at most `limit` UTF-16 units, never between the two halves of a character such as an emoji. */
export function chunkByCharacters(text: string, limit: number): string[] {
  const pieces: string[] = [];
  let current = '';
  for (const character of text) {
    if (current.length + character.length > limit) {
      pieces.push(current);
      current = '';
    }
    current += character;
  }
  if (current || !pieces.length) pieces.push(current);
  return pieces;
}

/**
 * Puts a zero-width space before each *, _, ~ or backtick that a chat app could read as formatting. A mark can open formatting
 * when a non-space follows it and no letter or digit comes before it, and close it the other way round. A mark that can do
 * neither, such as "a * b" or "3*4", is left as typed. Used on words only, never on code, links or addresses.
 */
export function escapeMarks(text: string): string {
  const isWord = (char: string) => /\w/.test(char);
  const isSpace = (char: string) => char === '' || /\s/.test(char);
  return text.replace(/[*_~`]/g, (mark, index: number) => {
    const before = text[index - 1] ?? '';
    const after = text[index + 1] ?? '';
    const opens = !isSpace(after) && !isWord(before);
    const closes = !isSpace(before) && !isWord(after);
    return opens || closes ? `\u200B${mark}` : mark;
  });
}

/** Cut to `most` characters at a word boundary, with an ellipsis. Run it only on text that is already redacted. */
export function cutWords(text: string, most: number): string {
  if (text.length <= most) return text;
  const cut = text.slice(0, most - 1);
  const space = cut.search(/\s\S*$/);
  return `${space > most / 2 ? cut.slice(0, space) : cut}…`;
}

/** Code for a chat app whose only code block is ```. Three backticks inside would end it early, so an invisible space goes between them. */
export function keptOpen(code: string): string {
  return code.replace(/`{3,}/g, (run) => run.split('').join('\u200B'));
}
