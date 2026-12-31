/**
 * Tic's replies as WhatsApp writes them: *bold*, _italic_, ~strike~ and ``` for code. WhatsApp has no headings or links, so a
 * heading becomes bold and a link keeps its address in brackets. Code is kept exactly as written.
 */
import type { List, ListItem, PhrasingContent, RootContent } from 'mdast';
import { chunkByCharacters, escapeMarks, imageWords, linkWords, parseMarkdown, plainInline, tableText } from '@/lib/outbound/markdown';
import { markdownParts } from '@/lib/markdown/bounds';

const FENCE_ROOM = 8;

/** WhatsApp takes long messages, but a shorter piece reads better on a phone and fails less often. */
export const WHATSAPP_PIECE = 3_500;

/** Converts the words of one reply from Markdown to WhatsApp's own marks, read by the same parser as the other chat apps. */
export function toWhatsApp(markdown: string): string {
  const root = parseMarkdown(markdown);
  // Only a message in one part has positions that are positions in the message, so a bullet's own mark is kept only then.
  const single = markdownParts(markdown).length === 1 ? markdown : undefined;
  return blocksText(root.children, single);
}

/** A heading or a list or code block may be followed by its next line, as in the reply; other blocks get a blank line. */
const gapAfter = (node: RootContent) => (node.type === 'heading' || node.type === 'list' || node.type === 'code' ? '\n' : '\n\n');

function blocksText(nodes: RootContent[], source: string | undefined, tight = false): string {
  let out = '';
  let previous: RootContent | undefined;
  for (const node of nodes) {
    const text = blockText(node, source);
    if (!text) continue;
    out += previous ? `${tight ? '\n' : gapAfter(previous)}${text}` : text;
    previous = node;
  }
  return out;
}

/** A code block is kept as written. One that holds a fence would close early, so its backticks show as ˋ and its lines go out as plain words. */
function codeText(code: string): string {
  return code.includes('```') ? code.replaceAll('`', 'ˋ').split('\n').map(escapeMarks).join('\n') : `\`\`\`\n${code}\n\`\`\``;
}

function blockText(node: RootContent, source: string | undefined): string {
  switch (node.type) {
    case 'paragraph': return inline(node.children);
    case 'heading': return `*${escapeMarks(plainInline(node.children))}*`;
    case 'code': return codeText(node.value);
    case 'list': return listText(node, source);
    case 'blockquote': return blocksText(node.children, source).split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
    case 'table': return codeText(tableText(node, plainInline));
    case 'thematicBreak': return '──────────';
    case 'html': return escapeMarks(node.value);
    default:
      // An allow-listed tag block: a details block is its summary in bold, then its body.
      if (isElement(node)) return element(node.data.hName, node.children, source, true);
      return '';
  }
}

function listText(list: List, source: string | undefined): string {
  return list.children.map((item: ListItem, index) => {
    const mark = list.ordered ? `${(list.start ?? 1) + index}. ` : bulletMark(item, source);
    const check = item.checked === true ? '☑ ' : item.checked === false ? '☐ ' : '';
    // Every level is indented two spaces, so a nested list reads as nested.
    // A list written without blank lines between its items keeps its item's blocks on consecutive lines.
    const lines = (check + blocksText(item.children, source, !list.spread && !item.spread)).split('\n');
    return [`${mark}${lines[0] ?? ''}`, ...lines.slice(1).map((line) => (line ? `  ${line}` : ''))].join('\n');
  }).join('\n');
}

/** The bullet as the reply wrote it (`*`, `+` or `-`), when its position is known. */
function bulletMark(item: ListItem, source: string | undefined): string {
  const at = item.position?.start.offset;
  const char = source !== undefined && at !== undefined ? source.charAt(at) : '';
  return `${/[*+-]/.test(char) ? char : '-'} `;
}

/** The allow-listed HTML elements (see lib/markdown/html.ts) are not in the mdast types, so they are read here as plain nodes. */
interface Element { type: string; data: { hName: string }; children: Array<RootContent | PhrasingContent> }
const isElement = (node: unknown): node is Element => (node as { type?: string }).type === 'htmlElement';

/** An allow-listed tag as WhatsApp marks: summary and bold as bold, italic, strike and kbd as code; other tags keep their words. */
function element(name: string, children: Array<RootContent | PhrasingContent>, source: string | undefined, block: boolean): string {
  const inner = (): string => (block ? blocksText(children as RootContent[], source) : inline(children as PhrasingContent[]));
  switch (name) {
    case 'summary': return wrap('*', inner());
    case 'details': return block ? blocksText(children as RootContent[], source) : inline(children as PhrasingContent[]) + ' ';
    case 'b': return wrap('*', inner());
    case 'i': return wrap('_', inner());
    case 's': return wrap('~', inner());
    case 'kbd': return codeSpan(children.map((child) => plainInline([child as PhrasingContent])).join(''));
    default: return inner();
  }
}

function inline(nodes: PhrasingContent[]): string {
  return nodes.map((node): string => {
    if (isElement(node)) return element(node.data.hName, node.children, undefined, false);
    switch (node.type) {
      case 'text': return escapeMarks(node.value);
      case 'break': return '\n';
      case 'strong': return wrap('*', inline(node.children));
      case 'emphasis': return wrap('_', inline(node.children));
      case 'delete': return wrap('~', inline(node.children));
      // Code is never read for marks, so its text goes out as written.
      case 'inlineCode': return codeSpan(node.value);
      case 'link': return linkWords(escapeMarks(plainInline(node.children)), node.url);
      case 'image': return escapeMarks(imageWords(node.alt));
      case 'html': return escapeMarks(node.value);
      default: return 'children' in node ? inline(node.children as PhrasingContent[]) : '';
    }
  }).join('');
}

/** Code inside a sentence: one backtick, as WhatsApp's help shows it, or three when the text holds a backtick. */
const codeSpan = (text: string) => (!text ? '' : text.includes('`') ? `\`\`\`${text}\`\`\`` : `\`${text}\``);

const wrap = (mark: string, inner: string) => (inner ? `${mark}${inner}${mark}` : '');

/**
 * Cuts text into pieces that each fit. Breaks fall between paragraphs, then between lines, and only as a last resort inside a
 * line. A code block cut across pieces is closed at the end of one and opened again at the start of the next.
 */
export function splitWhatsApp(text: string, limit = WHATSAPP_PIECE): string[] {
  // A fence closed or reopened at a cut adds up to 8 characters, so the pieces are cut shorter than the limit to leave room.
  const room = limit - FENCE_ROOM;
  const pieces: string[] = [];
  let current = '';
  const flush = () => {
    if (current.trim()) pieces.push(current.replace(/\s+$/, ''));
    current = '';
  };
  const add = (block: string) => {
    if (current && current.length + 2 + block.length > room) flush();
    current = current ? `${current}\n\n${block}` : block;
  };
  for (const paragraph of text.split(/\n{2,}/)) {
    if (paragraph.length <= room) {
      add(paragraph);
      continue;
    }
    for (const line of paragraph.split('\n')) {
      for (const slice of chunkByCharacters(line, room)) {
        if (current && current.length + 1 + slice.length > room) flush();
        current = current ? `${current}\n${slice}` : slice;
      }
    }
    flush();
  }
  flush();
  return rejoinFences(pieces.length ? pieces : [text]);
}

/** Keeps every fenced code block closed inside its own piece, reopening it in the next one when a cut falls inside it. */
function rejoinFences(pieces: string[]): string[] {
  let carry = false;
  return pieces.map((piece) => {
    const body = carry ? `\`\`\`\n${piece}` : piece;
    const fences = (piece.match(/```/g) ?? []).length;
    const inside = carry !== (fences % 2 === 1);
    carry = inside;
    return inside ? `${body}\n\`\`\`` : body;
  });
}
