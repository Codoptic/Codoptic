/**
 * A message's Markdown as Telegram takes it: plain words plus `entities` (Bot API, "Formatting options"). Unlike parse_mode,
 * nothing needs escaping, so no words can be read as markup, and a long message is cut by position with no tags to repair.
 */
import type { PhrasingContent, RootContent } from 'mdast';
import { imageWords, linkAddress, linkWords, MERMAID_LABEL, parseMarkdown, plainInline, tableText } from './markdown';

export interface TelegramEntity {
  type: 'bold' | 'italic' | 'strikethrough' | 'code' | 'pre' | 'blockquote' | 'text_link';
  /** Both in UTF-16 units, as JavaScript counts a string. */
  offset: number;
  length: number;
  url?: string;
  language?: string;
}

export interface Formatted {
  text: string;
  entities: TelegramEntity[];
}

const MESSAGE_LIMIT = 4096;
/** Telegram keeps only the first hundred or so entities of one message and drops the rest without saying. */
const MAX_ENTITIES = 100;

export function telegramMessage(source: string): Formatted {
  let text = '';
  let indent = '';
  const entities: TelegramEntity[] = [];
  const open = new Set<TelegramEntity['type']>();

  const write = (words: string) => void (text += indent ? words.replace(/\n/g, `\n${indent}`) : words);
  const mark = (type: TelegramEntity['type'], draw: () => void, extra: Partial<TelegramEntity> = {}) => {
    // Bold in a heading, or a quote in a quote, is already marked.
    if (open.has(type)) return draw();
    open.add(type);
    const offset = text.length;
    draw();
    open.delete(type);
    if (text.length > offset) entities.push({ type, offset, length: text.length - offset, ...extra });
  };
  /** Kept exactly, so the indent of a list is not put inside it. */
  const pre = (words: string, language?: string) => mark('pre', () => void (text += words), language ? { language } : {});

  const inline = (nodes: PhrasingContent[]): void => {
    for (const node of nodes) {
      switch (node.type) {
        case 'text': case 'html': write(node.value); break;
        case 'break': write('\n'); break;
        case 'strong': mark('bold', () => inline(node.children)); break;
        case 'emphasis': mark('italic', () => inline(node.children)); break;
        case 'delete': mark('strikethrough', () => inline(node.children)); break;
        // Link words cannot also be code.
        case 'inlineCode': if (open.has('text_link')) write(node.value); else mark('code', () => write(node.value)); break;
        case 'image': write(imageWords(node.alt)); break;
        case 'link': {
          const label = plainInline(node.children);
          const address = linkAddress(node.url, ['http:', 'https:']);
          // Telegram refuses a link to a host with no dot, such as localhost.
          if (address?.hostname.includes('.') && label && linkWords(label, node.url) !== label) mark('text_link', () => inline(node.children), { url: address.href });
          else write(linkWords(label, node.url));
          break;
        }
        default:
          // A details summary is bold, and the body after it is set apart from it.
          if ((node as { data?: { hName?: unknown } }).data?.hName === 'summary') { mark('bold', () => inline((node as { children: PhrasingContent[] }).children)); write(' '); }
          else if ('children' in node) inline(node.children);
      }
    }
  };

  const block = (node: RootContent): void => {
    switch (node.type) {
      case 'paragraph': inline(node.children); break;
      case 'heading': mark('bold', () => inline(node.children)); break;
      case 'blockquote': mark('blockquote', () => blocks(node.children, '\n\n')); break;
      case 'code':
        if (node.lang === 'mermaid') write(`${MERMAID_LABEL}\n`);
        pre(node.value, /^[\w+#.-]{1,32}$/.test(node.lang ?? '') ? node.lang! : undefined);
        break;
      case 'table': pre(tableText(node, plainInline)); break;
      case 'list': {
        // The parser can mark a list loose because of a blank line after it, such as one inside a quote. Only a blank between items counts.
        const loose = node.spread && (hasGap(node.children) || node.children.some((item) => hasGap(item.children)));
        node.children.forEach((item, index) => {
          if (index) write(loose ? '\n\n' : '\n');
          // A task item shows its box in place of the bullet; an ordered one keeps its number before the box.
          const box = typeof item.checked === 'boolean' ? (item.checked ? '☑ ' : '☐ ') : undefined;
          const bullet = node.ordered ? `${(node.start ?? 1) + index}. ${box ?? ''}` : (box ?? '• ');
          write(bullet);
          const outer = indent;
          indent += ' '.repeat(bullet.length);
          blocks(item.children, item.spread && hasGap(item.children) ? '\n\n' : '\n');
          indent = outer;
        });
        break;
      }
      case 'thematicBreak': write('──────────'); break;
      case 'html': write(node.value); break;
      default: if ('children' in node) blocks(node.children as RootContent[], '\n\n');
    }
  };
  const blocks = (nodes: RootContent[], between: string) => nodes.forEach((node, index) => {
    if (index) write(between);
    block(node);
  });

  blocks(parseMarkdown(source).children, '\n\n');
  if (!text.trim()) return { text: source, entities: [] };
  return { text, entities: clearOfCode(entities).sort((a, b) => a.offset - b.offset || b.length - a.length) };
}

/** True when a blank line separates two of these blocks, judged by their lines in the source. */
function hasGap(nodes: { position?: { start: { line: number }; end: { line: number } } }[]): boolean {
  return nodes.some((node, index) => {
    const before = nodes[index - 1]?.position;
    const current = node.position;
    return index > 0 && !!before && !!current && current.start.line - before.end.line > 1;
  });
}

/** Telegram allows no bold, italic or strikethrough on code, so those are cut around it. */
function clearOfCode(entities: TelegramEntity[]): TelegramEntity[] {
  const code = entities.filter((entity) => entity.type === 'code' || entity.type === 'pre').sort((a, b) => a.offset - b.offset);
  return entities.flatMap((entity) => {
    if (entity.type !== 'bold' && entity.type !== 'italic' && entity.type !== 'strikethrough') return [entity];
    const end = entity.offset + entity.length;
    const parts: TelegramEntity[] = [];
    let from = entity.offset;
    for (const inner of code) {
      if (inner.offset + inner.length <= from || inner.offset >= end) continue;
      if (inner.offset > from) parts.push({ ...entity, offset: from, length: inner.offset - from });
      from = inner.offset + inner.length;
    }
    if (from < end) parts.push({ ...entity, offset: from, length: end - from });
    return parts;
  });
}

/** A line of ours, then words that must be seen exactly as written, such as what a yes would run. */
export function literalBlock(heading: string, exact: string): Formatted {
  return { text: `${heading}\n${exact}`, entities: exact ? [{ type: 'pre', offset: heading.length + 1, length: exact.length }] : [] };
}

/** Where the piece starting at `from` ends: at a paragraph, line or word, and never inside a block or link that fits in one message. */
function cutAfter({ text, entities }: Formatted, from: number, limit: number): number {
  let most = from;
  // Telegram counts characters, so an emoji is one and is never halved.
  for (let count = 0; most < text.length && count < limit; count += 1) most += text.codePointAt(most)! > 0xffff ? 2 : 1;
  const inPiece = entities.filter((entity) => entity.offset < most && entity.offset + entity.length > from);
  if (inPiece.length > MAX_ENTITIES) most = Math.max(from + 1, inPiece[MAX_ENTITIES]!.offset);
  if (most >= text.length) return text.length;

  const whole = entities.filter((entity) => (entity.type === 'pre' || entity.type === 'code' || entity.type === 'text_link') && entity.length <= limit);
  let near: { at: number; score: number } | undefined;
  let far = 0;
  let anywhere = 0;
  for (let at = most; at > from; at -= 1) {
    if (whole.some((entity) => at > entity.offset && at < entity.offset + entity.length)) continue;
    if (/[\udc00-\udfff]/.test(text[at] ?? '')) continue;
    const score = text[at - 1] === '\n' ? (text[at - 2] === '\n' ? 3 : 2) : text[at - 1] === ' ' || whole.some((entity) => entity.offset === at) ? 1 : 0;
    anywhere ||= at;
    if (!score) continue;
    far ||= at;
    if (at >= from + (most - from) / 2 && score > (near?.score ?? 0)) near = { at, score };
  }
  return near?.at ?? (far || anywhere || most);
}

/** Pieces Telegram accepts (4096 characters, or 1024 for a caption). A style or long block that is cut goes on in the next. */
export function splitFormatted(message: Formatted, limit = MESSAGE_LIMIT): Formatted[] {
  const { text, entities } = message;
  const pieces: Formatted[] = [];
  for (let from = 0; from < text.length;) {
    const cut = cutAfter(message, from, limit);
    let start = from;
    let end = cut;
    while (start < end && text[start] === '\n') start += 1;
    while (end > start && /\s/.test(text[end - 1]!)) end -= 1;
    if (end > start) {
      pieces.push({
        text: text.slice(start, end),
        entities: entities.flatMap((entity) => {
          const offset = Math.max(entity.offset, start);
          const length = Math.min(entity.offset + entity.length, end) - offset;
          return length > 0 ? [{ ...entity, offset: offset - start, length }] : [];
        }),
      });
    }
    from = cut;
  }
  return pieces.length ? pieces : [{ text, entities: [] }];
}

/** The same words with no entities. Addresses that were behind link words are written out, so none is lost. */
export function withoutFormatting({ text, entities }: Formatted): string {
  return entities
    .filter((entity) => entity.type === 'text_link')
    .sort((a, b) => b.offset - a.offset)
    .reduce((all, link) => `${all.slice(0, link.offset + link.length)} (${link.url})${all.slice(link.offset + link.length)}`, text);
}
