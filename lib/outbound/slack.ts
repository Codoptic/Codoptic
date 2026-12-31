/**
 * A message's Markdown as Slack takes it: mrkdwn text for chat.postMessage and chat.update. Slack reads only &, < and > as
 * markup characters, so those are escaped and nothing else is. A long reply is split at block boundaries; a code block that
 * must be cut is closed and reopened, so each piece renders on its own. Built on the same parser as telegram.ts and email.ts.
 */
import type { Blockquote, Code, List, ListItem, PhrasingContent, RootContent, Table } from 'mdast';
import { chunkByCharacters, escapeMarks, imageWords, linkAddress, MERMAID_LABEL, parseMarkdown, plainInline, tableText } from './markdown';

/** Slack's limit for text is about 40,000 characters, but long messages read badly. Pieces stay well under that. */
export const SLACK_PIECE_LIMIT = 3500;

/** Escapes the three characters Slack reads as markup. */
export const escapeSlack = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Words as Slack shows them: the three markup characters escaped, and marks that would format kept as text. */
const words = (text: string): string => escapeSlack(escapeMarks(text));

/** Text the person must see exactly as written (a command, a file name), with no Markdown read from it. */
export function slackLiteral(heading: string, exact: string): string {
  // Slack shows only ``` as a code block. A run of three inside it gets a zero-width space, so it cannot close the block early.
  return `*${escapeSlack(heading)}*\n\`\`\`\n${escapeSlack(exact.replace(/`(?=`)/g, '`\u200B'))}\n\`\`\``;
}

/** An allow-listed HTML tag (see lib/markdown/html.ts) drawn as Slack markup. Tags with no Slack form keep their words. */
interface HtmlElement { type: 'htmlElement'; data?: { hName?: unknown }; children?: unknown[] }

function htmlInline(node: HtmlElement): string {
  const inner = inline((node.children ?? []) as PhrasingContent[]);
  switch (String(node.data?.hName ?? '')) {
    // The summary is set apart from the body that follows it.
    case 'details': return (node.children ?? []).map((child) => inline([child as PhrasingContent])).filter(Boolean).map((text, index) => (index ? ` ${text}` : `${text}`)).join('');
    case 'summary': return inner ? `*${inner}*` : '';
    case 'b': return inner ? `*${inner}*` : '';
    case 'i': return inner ? `_${inner}_` : '';
    case 's': return inner ? `~${inner}~` : '';
    // Keys are shown as code. Code already inside the tag (kbd around `x`) is not wrapped again, which would read as double backticks.
    case 'kbd': {
      const keys = plainInline((node.children ?? []) as PhrasingContent[]);
      return keys && !keys.includes('`') ? `\`${escapeSlack(keys)}\`` : inner;
    }
    default: return inner;
  }
}

function inline(nodes: PhrasingContent[]): string {
  return nodes.map((node): string => {
    if ((node as { type: string }).type === 'htmlElement') return htmlInline(node as unknown as HtmlElement);
    switch (node.type) {
      case 'text': return words(node.value);
      case 'html': return escapeSlack(node.value);
      case 'break': return '\n';
      case 'strong': return `*${inline(node.children)}*`;
      case 'emphasis': return `_${inline(node.children)}_`;
      case 'delete': return `~${inline(node.children)}~`;
      // A backtick inside a code span cannot be shown in Slack's code span, so the words go out as plain text.
      case 'inlineCode': return node.value.includes('`') ? words(node.value) : `\`${escapeSlack(node.value)}\``;
      case 'image': return escapeSlack(imageWords(node.alt));
      case 'link': {
        const label = plainInline(node.children);
        const address = linkAddress(node.url);
        // Slack shows the words and opens the address on a tap, so the address is not written out again.
        if (!address || !label) return escapeSlack(label || node.url);
        // Slack ends a link address at its first |, < or >, so those are percent-encoded: the address stays one link and opens the same page.
        // Its & is escaped too, so an entity-like part of the address (&lt;) is read as typed, not decoded.
        return `<${escapeSlack(address.href.replace(/[|<>]/g, encodeURIComponent))}|${escapeSlack(label)}>`;
      }
      default: return words(plainInline([node]));
    }
  }).join('');
}

function listText(list: List, depth: number): string {
  const indent = '  '.repeat(depth);
  return list.children.map((item: ListItem, index) => {
    const marker = list.ordered ? `${(list.start ?? 1) + index}.` : item.checked === true ? '☑' : item.checked === false ? '☐' : '•';
    // A later paragraph, code block or quote of the item sits under the item's text. A nested list already carries its own indent.
    const pad = ' '.repeat(indent.length + marker.length + 1);
    const body = item.children.map((child, position) => {
      if (child.type === 'list') return listText(child, depth + 1);
      const text = blockText(child, depth);
      return position ? text.split('\n').map((line) => (line ? `${pad}${line}` : line)).join('\n') : text;
    }).join('\n');
    return `${indent}${marker} ${body}`;
  }).join('\n');
}

function quoteText(block: Blockquote): string {
  return block.children.map((child) => blockText(child, 0)).join('\n\n').split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
}

function codeText(node: Code): string {
  if (node.lang === 'mermaid') return `${escapeSlack(MERMAID_LABEL)}\n${fenced(node.value)}`;
  return fenced(node.value);
}

/** A code block. One that holds a fence would close early in Slack, and a backtick left in plain words would start formatting, so its backticks show as ˋ. */
const fenced = (code: string) => (code.includes('```') ? code.replaceAll('`', 'ˋ').split('\n').map(words).join('\n') : `\`\`\`\n${escapeSlack(code)}\n\`\`\``);

/** A block-level allow-listed tag: a details block is its summary in bold, then its body. */
function htmlBlock(node: HtmlElement, depth: number): string {
  const tag = String(node.data?.hName ?? '');
  const children = (node.children ?? []) as RootContent[];
  if (tag === 'summary') return `*${children.map((child) => (child.type === 'paragraph' ? blockText(child, depth) : inline([child as PhrasingContent]))).join('')}*`;
  if (tag === 'details') return children.map((child) => blockText(child, depth)).filter(Boolean).join('\n\n');
  return htmlInline(node);
}

function blockText(node: RootContent, depth: number): string {
  if ((node as { type: string }).type === 'htmlElement') return htmlBlock(node as unknown as HtmlElement, depth);
  switch (node.type) {
    case 'paragraph': return inline(node.children);
    case 'heading': return `*${words(plainInline(node.children))}*`;
    case 'code': return codeText(node);
    case 'list': return listText(node, depth);
    case 'blockquote': return quoteText(node);
    case 'thematicBreak': return '──────────';
    case 'table': return fenced(tableText(node, plainInline));
    case 'html': return escapeSlack(node.value);
    default: return '';
  }
}

/** The whole message as one mrkdwn string. Empty input gives an empty string. */
export function slackText(source: string): string {
  return parseMarkdown(source).children.map((node) => blockText(node, 0)).filter(Boolean).join('\n\n');
}

/** Slack's table block: at most 100 rows, 20 columns and 10,000 characters of cell text in a message. */
const TABLE_ROWS = 100;
const TABLE_COLUMNS = 20;
const TABLE_CHARACTERS = 10_000;
/** A section block takes at most 3,000 characters of mrkdwn. */
const SECTION_CHARACTERS = 3_000;

/**
 * The message as Block Kit blocks, with each table as a native table block and the words between them as sections, or null
 * when there is no table, or a table or section is beyond Slack's limits. The plain text form still goes with the blocks.
 */
export function slackBlocks(source: string): unknown[] | null {
  const blocks: unknown[] = [];
  let words: string[] = [];
  let characters = 0;
  let tables = 0;
  const flush = (): boolean => {
    const text = words.join('\n\n');
    words = [];
    if (!text) return true;
    if (text.length > SECTION_CHARACTERS) return false;
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text } });
    return true;
  };
  for (const node of parseMarkdown(source).children) {
    if (node.type !== 'table') {
      const text = blockText(node, 0);
      if (text) words.push(text);
      continue;
    }
    if (!flush()) return null;
    const native = tableBlock(node);
    if (!native) return null;
    characters += native.characters;
    if (characters > TABLE_CHARACTERS) return null;
    tables++;
    blocks.push(native.block);
  }
  if (!tables || !flush()) return null;
  return blocks;
}

function tableBlock(table: Table): { block: unknown; characters: number } | null {
  if (table.children.length > TABLE_ROWS || table.children.some((row) => row.children.length > TABLE_COLUMNS)) return null;
  let characters = 0;
  const rows = table.children.map((row) => row.children.map((cell) => {
    // A raw_text cell is taken as written, so no escaping is needed; an empty one needs a space to be shown.
    const text = plainInline(cell.children).replace(/\n/g, ' ');
    characters += text.length;
    return { type: 'raw_text', text: text || ' ' };
  }));
  const alignment = { left: 'left', right: 'right', center: 'center' } as const;
  // Column settings are sent only when a column is aligned; otherwise Slack's defaults apply.
  const column_settings = table.align?.some((align) => align) ? table.align.map((align) => (align && alignment[align] ? { align: alignment[align] } : {})) : undefined;
  return { block: { type: 'table', ...(column_settings ? { column_settings } : {}), rows }, characters };
}

/**
 * Splits mrkdwn into pieces of at most `limit` characters, cut at lines. A code block that is cut
 * is closed at the cut and opened again on the next piece.
 */
export function splitSlack(text: string, limit = SLACK_PIECE_LIMIT): string[] {
  if (text.length <= limit) return [text];
  // A fence closed or reopened at a cut adds up to 8 characters, so the pieces are cut shorter than the limit to leave room.
  const room = limit - 8;
  const pieces: string[] = [];
  let current = '';
  let fence = false;
  const push = () => {
    if (!current.trim()) return;
    pieces.push(fence ? `${current}\n\`\`\`` : current);
    current = fence ? '```\n' : '';
  };
  for (const line of text.split('\n')) {
    const toggles = line.trimStart().startsWith('```');
    // A single line longer than the room is cut by characters, never inside an emoji.
    const parts = line.length > room ? chunkByCharacters(line, room) : [line];
    for (const part of parts) {
      const next = current ? `${current}\n${part}` : part;
      if (next.length > room) {
        push();
        current = fence ? `\`\`\`\n${part}` : part;
      } else {
        current = next;
      }
    }
    if (toggles) fence = !fence;
  }
  push();
  return pieces.filter(Boolean);
}
