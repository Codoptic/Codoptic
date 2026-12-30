/**
 * The editor's document and the Markdown that is sent, both ways. What is typed is sent as typed: nothing is escaped, so
 * `a * b` or a path with underscores stays itself. Pure, so it is tested without a page.
 */

export interface DocMark {
  type: string;
}
export interface DocNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  text?: string;
  marks?: DocMark[];
}

/**
 * How a mention chip is written in the message. A bracket in the label is escaped, and a space, bracket, parenthesis or percent in
 * the path is percent-encoded: the link renderer decodes the path again, so the file is still reached. Messages saved before this
 * was done are left as they are.
 */
export const mentionMarkdown = (attrs: Record<string, unknown>): string => {
  const label = String(attrs.label ?? '').replace(/[[\]\\]/g, '\\$&');
  // Every character here is ASCII; encodeURIComponent would leave ( ) as they are.
  const path = String(attrs.path ?? '').replace(/[%\s()[\]<>]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  return `[${label}](${path})`;
};

/** Outermost first. Code is last because nothing can be marked inside it. */
const MARK_ORDER = ['bold', 'italic', 'strike', 'code'];
const DELIMITER: Record<string, string> = { bold: '**', italic: '*', strike: '~~' };

function longestRun(text: string, char: string): number {
  let longest = 0;
  let run = 0;
  for (const c of text) {
    run = c === char ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return longest;
}

function inlineCode(text: string): string {
  const fence = '`'.repeat(longestRun(text, '`') + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function inlineMarkdown(nodes: DocNode[] = []): string {
  let out = '';
  const open: string[] = [];
  const closeTo = (depth: number) => {
    // A closing mark may not follow a space, so trailing space goes after it.
    const spaces = /[ \t]*$/.exec(out)![0];
    out = out.slice(0, out.length - spaces.length);
    while (open.length > depth) out += DELIMITER[open.pop()!];
    out += spaces;
  };
  for (const node of nodes) {
    const marks = (node.marks ?? []).map((mark) => mark.type);
    const wanted = MARK_ORDER.filter((mark) => mark !== 'code' && marks.includes(mark));
    let same = 0;
    while (same < open.length && wanted.includes(open[same]!)) same++;
    if (open.length > same) closeTo(same);
    const text = node.type === 'mention' ? mentionMarkdown(node.attrs ?? {}) : node.type === 'hardBreak' ? '\n' : (node.text ?? '');
    const toOpen = wanted.filter((mark) => !open.includes(mark));
    // An opening mark may not be followed by a space, so leading space goes before it.
    const lead = toOpen.length ? /^[ \t]*/.exec(text)![0] : '';
    out += lead;
    for (const mark of toOpen) {
      open.push(mark);
      out += DELIMITER[mark];
    }
    const rest = text.slice(lead.length);
    out += marks.includes('code') ? inlineCode(rest) : rest;
  }
  closeTo(0);
  return out;
}

function fenced(node: DocNode): string {
  const code = (node.content ?? []).map((child) => child.text ?? '').join('');
  const fence = '`'.repeat(Math.max(3, longestRun(code, '`') + 1));
  return `${fence}${String(node.attrs?.language ?? '')}\n${code}\n${fence}`;
}

function listMarkdown(node: DocNode): string {
  const ordered = node.type === 'orderedList';
  const start = Number(node.attrs?.start ?? 1);
  return (node.content ?? [])
    .map((item, index) => {
      const marker = ordered ? `${start + index}. ` : '- ';
      const inner = blocksMarkdown(item.content ?? []);
      return inner
        .split('\n')
        .map((line, at) => (at === 0 ? `${marker}${line}` : `${' '.repeat(marker.length)}${line}`))
        .join('\n');
    })
    .join('\n');
}

function blockMarkdown(node: DocNode): string {
  switch (node.type) {
    case 'codeBlock':
      return fenced(node);
    case 'blockquote':
      return blocksMarkdown(node.content ?? [])
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n');
    case 'bulletList':
    case 'orderedList':
      return listMarkdown(node);
    case 'heading':
      return `${'#'.repeat(Number(node.attrs?.level ?? 1))} ${inlineMarkdown(node.content)}`;
    default:
      return inlineMarkdown(node.content);
  }
}

/** One line per block. A quote or list takes the next line into itself, so a blank line ends it. */
function blocksMarkdown(blocks: DocNode[]): string {
  let out = '';
  blocks.forEach((block, index) => {
    const before = blocks[index - 1];
    if (before) {
      const swallows = ['blockquote', 'bulletList', 'orderedList'].includes(before.type);
      out += swallows && block.type === 'paragraph' && block.content?.length ? '\n\n' : '\n';
    }
    out += blockMarkdown(block);
  });
  return out;
}

export function docToMarkdown(doc: DocNode): string {
  const blocks = [...(doc.content ?? [])];
  // The editor keeps an empty line after a block so there is somewhere to type; it is not part of the message.
  while (blocks.length > 1 && blocks.at(-1)!.type === 'paragraph' && !blocks.at(-1)!.content?.length) blocks.pop();
  return blocksMarkdown(blocks);
}

const INLINE = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|(?<=^|[\s(])\*\*(?=\S)([^*]+?)(?<=\S)\*\*(?=$|[\s).,;:!?])/g;

/** Inline code and bold are shown formatted; every other mark stays as the characters it is. */
export function inlineNodes(line: string): DocNode[] {
  const nodes: DocNode[] = [];
  let from = 0;
  for (const match of line.matchAll(INLINE)) {
    if (match.index > from) nodes.push({ type: 'text', text: line.slice(from, match.index) });
    if (match[1]) nodes.push({ type: 'text', text: match[2]!, marks: [{ type: 'code' }] });
    else nodes.push({ type: 'text', text: match[3]!, marks: [{ type: 'bold' }] });
    from = match.index + match[0].length;
  }
  if (from < line.length) nodes.push({ type: 'text', text: line.slice(from) });
  return nodes;
}

const paragraph = (line: string): DocNode => (line ? { type: 'paragraph', content: inlineNodes(line) } : { type: 'paragraph' });
const FENCE = /^(`{3,})([A-Za-z0-9_+.#-]*)\s*$/;

/**
 * Text that arrives whole (a paste, or a message put back to edit): fences and quotes become blocks, the rest stays line
 * for line. Lists and headings are left as typed, so pasted code or logs are never re-numbered or re-marked.
 */
export function markdownToBlocks(text: string): DocNode[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: DocNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = FENCE.exec(lines[i]!);
    if (fence) {
      let end = i + 1;
      while (end < lines.length && !(lines[end]!.startsWith(fence[1]!) && /^`+\s*$/.test(lines[end]!))) end++;
      if (end < lines.length) {
        const code = lines.slice(i + 1, end).join('\n');
        blocks.push({ type: 'codeBlock', attrs: { language: fence[2] || null }, ...(code ? { content: [{ type: 'text', text: code }] } : {}) });
        i = end;
        continue;
      }
    }
    if (/^>( |$)/.test(lines[i]!)) {
      const quoted: string[] = [];
      while (i < lines.length && /^>( |$)/.test(lines[i]!)) quoted.push(lines[i++]!.replace(/^> ?/, ''));
      blocks.push({ type: 'blockquote', content: markdownToBlocks(quoted.join('\n')) });
      // The blank line that ends the quote is part of it, not an empty line of the message.
      const next = lines[i + 1];
      if (lines[i] !== '' || next === undefined || next === '' || FENCE.test(next) || /^>( |$)/.test(next)) i--;
      continue;
    }
    blocks.push(paragraph(lines[i]!));
  }
  return blocks;
}

export const markdownToDoc = (text: string): DocNode => ({ type: 'doc', content: markdownToBlocks(text) });
