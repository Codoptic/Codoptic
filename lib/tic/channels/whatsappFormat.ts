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

function blocksText(nodes: RootContent[], source: string | undefined, depth = 0): string {
  let out = '';
  let previous: RootContent | undefined;
  for (const node of nodes) {
    const text = blockText(node, source, depth);
    if (!text) continue;
    out += previous ? `${gapAfter(previous)}${text}` : text;
    previous = node;
  }
  return out;
}

function blockText(node: RootContent, source: string | undefined, depth: number): string {
  switch (node.type) {
    case 'paragraph': return inline(node.children);
    case 'heading': return `*${escapeMarks(plainInline(node.children))}*`;
    case 'code': return `\`\`\`\n${node.value}\n\`\`\``;
    case 'list': return listText(node, source, depth);
    case 'blockquote': return blocksText(node.children, source, depth).split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
    case 'table': return `\`\`\`\n${tableText(node, plainInline)}\n\`\`\``;
    case 'thematicBreak': return '──────────';
    case 'html': return escapeMarks(node.value);
    default: return '';
  }
}

function listText(list: List, source: string | undefined, depth: number): string {
  return list.children.map((item: ListItem, index) => {
    const number = (list.start ?? 1) + index;
    const mark = list.ordered ? `${number}. ` : bulletMark(item, source);
    const check = item.checked === true ? '☑ ' : item.checked === false ? '☐ ' : '';
    const body = blocksText(item.children, source, depth + 1);
    const lines = (check + body).split('\n');
    const pad = ' '.repeat(mark.length);
    return `${'  '.repeat(depth)}${mark}${lines[0] ?? ''}${lines.slice(1).map((line) => (line ? `\n${'  '.repeat(depth)}${pad}${line}` : '')).join('')}`;
  }).join('\n');
}

/** The bullet as the reply wrote it (`*`, `+` or `-`), when its position is known. */
function bulletMark(item: ListItem, source: string | undefined): string {
  const at = item.position?.start.offset;
  const char = source !== undefined && at !== undefined ? source.charAt(at) : '';
  return `${/[*+-]/.test(char) ? char : '-'} `;
}

function inline(nodes: PhrasingContent[]): string {
  return nodes.map((node): string => {
    switch (node.type) {
      case 'text': return escapeMarks(node.value);
      case 'break': return '\n';
      case 'strong': return wrap('*', inline(node.children));
      case 'emphasis': return wrap('_', inline(node.children));
      case 'delete': return wrap('~', inline(node.children));
      // Code is never read for marks, so its text goes out as written.
      case 'inlineCode': return node.value ? `\`\`\`${node.value}\`\`\`` : '';
      case 'link': return linkWords(escapeMarks(plainInline(node.children)), node.url);
      case 'image': return escapeMarks(imageWords(node.alt));
      case 'html': return escapeMarks(node.value);
      default: return 'children' in node ? inline(node.children as PhrasingContent[]) : '';
    }
  }).join('');
}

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
