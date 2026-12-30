/**
 * A message's Markdown as the two parts of an email: plain words and a page. Styles are inline, and there is no text or page
 * colour, so the mail program's light or dark theme supplies both. Raw HTML is shown as words, only web and mail addresses
 * become links, and no image is ever loaded.
 */
import type { PhrasingContent, RootContent } from 'mdast';
import { imageWords, linkAddress, linkWords, MERMAID_LABEL, parseMarkdown, plainInline, plainText } from './markdown';
import { diagramPictures, mermaidSpans, UNDRAWN_NOTE } from './diagramImage';

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const lines = (text: string) => escapeHtml(text).replace(/\n/g, '<br>');

const MONO = "font-family:Menlo,Consolas,'Courier New',monospace";
// Grey that shows on a light page and on a dark one.
const EDGE = '#9a9a9a';
const SHADE = 'background-color:rgba(127,127,127,0.15)';
const GAP = 'margin:0 0 12px';
const HEADING_PX = [20, 18, 16, 15, 15, 15];

function inline(nodes: PhrasingContent[]): string {
  return nodes.map((node) => {
    switch (node.type) {
      case 'text': case 'html': return lines(node.value);
      case 'break': return '<br>';
      case 'strong': return `<strong>${inline(node.children)}</strong>`;
      case 'emphasis': return `<em>${inline(node.children)}</em>`;
      case 'delete': return `<del>${inline(node.children)}</del>`;
      case 'inlineCode': return `<code style="${MONO};font-size:90%;${SHADE};padding:1px 4px;border-radius:4px;word-break:break-word">${escapeHtml(node.value)}</code>`;
      case 'image': return escapeHtml(imageWords(node.alt));
      case 'link': {
        const address = linkAddress(node.url);
        if (!address) return lines(linkWords(plainInline(node.children), node.url));
        return `<a href="${escapeHtml(address.href)}">${inline(node.children) || escapeHtml(node.url)}</a>`;
      }
      // A details summary is bold, and the body after it is set apart from it.
      default:
        if ((node as { data?: { hName?: unknown } }).data?.hName === 'summary') return `<strong>${inline((node as { children: PhrasingContent[] }).children)}</strong> `;
        return 'children' in node ? inline(node.children) : '';
    }
  }).join('');
}

/** `tight` is inside a list item written without blank lines, where a paragraph takes no space of its own. */
function block(node: RootContent, tight = false): string {
  switch (node.type) {
    case 'paragraph': return tight ? inline(node.children) : `<p style="${GAP}">${inline(node.children)}</p>`;
    case 'heading': return `<h${node.depth} style="margin:16px 0 8px;font-size:${HEADING_PX[node.depth - 1]}px;line-height:1.4">${inline(node.children)}</h${node.depth}>`;
    case 'blockquote': return `<blockquote style="${GAP};padding:0 0 0 12px;border-left:4px solid ${EDGE}">${blocks(node.children)}</blockquote>`;
    case 'code': {
      const cid = node.lang === 'mermaid' ? pictures.get(node.value) : undefined;
      // A diagram with a picture is shown as that picture, with its source under it, so nothing is lost.
      const label = cid
        ? `<p style="${GAP}"><img src="cid:${escapeHtml(cid)}" alt="${escapeHtml(MERMAID_LABEL)}" style="display:block;max-width:100%;height:auto;border:0"></p>`
        : node.lang === 'mermaid' ? `<p style="margin:0 0 4px;font-size:13px">${MERMAID_LABEL}</p>` : '';
      return `${label}<pre style="${GAP};padding:12px;${SHADE};border-radius:8px;${MONO};font-size:13px;line-height:20px;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere">${escapeHtml(node.value)}</pre>`;
    }
    case 'list': {
      const tag = node.ordered ? 'ol' : 'ul';
      const start = node.ordered && node.start != null && node.start !== 1 ? ` start="${Number(node.start)}"` : '';
      const items = node.children.map((item) => {
        const task = typeof item.checked === 'boolean';
        const check = task ? `${item.checked ? '&#9745;' : '&#9744;'} ` : '';
        return `<li style="margin:0 0 4px${task ? ';list-style:none' : ''}">${check}${item.children.map((child) => block(child, !node.spread && !item.spread)).join('')}</li>`;
      }).join('');
      return `<${tag}${start} style="${GAP};padding-left:24px">${items}</${tag}>`;
    }
    case 'table': {
      const rows = node.children.map((row, index) => {
        const tag = index === 0 ? 'th' : 'td';
        return `<tr>${row.children.map((cell, column) => `<${tag} style="border:1px solid ${EDGE};padding:6px 10px;text-align:${node.align?.[column] ?? 'left'};vertical-align:top">${inline(cell.children)}</${tag}>`).join('')}</tr>`;
      }).join('');
      return `<table style="${GAP};border-collapse:collapse">${rows}</table>`;
    }
    case 'thematicBreak': return `<hr style="border:none;border-top:1px solid ${EDGE};margin:16px 0">`;
    case 'html': return `<p style="${GAP}">${lines(node.value)}</p>`;
    default: return 'children' in node ? blocks(node.children as RootContent[]) : '';
  }
}

const blocks = (nodes: RootContent[]): string => nodes.map((node) => block(node)).join('');

/** Diagram source to the `cid` of its picture, for the drawing in progress. Drawing is synchronous, so one at a time is safe. */
let pictures: ReadonlyMap<string, string> = new Map();
const withPictures = <T>(cids: ReadonlyMap<string, string>, draw: () => T): T => {
  const before = pictures;
  pictures = cids;
  try {
    return draw();
  } finally {
    pictures = before;
  }
};

/** The Markdown as a piece of a page, to sit inside one. */
export const markdownHtml = (source: string, cids: ReadonlyMap<string, string> = new Map()): string => withPictures(cids, () => blocks(parseMarkdown(source).children));

/** Both parts of a message that is nothing but its words. */
export function markdownMail(words: string, cids: ReadonlyMap<string, string> = new Map()): { text: string; html: string } {
  // A diagram with no picture gets one plain line before its source, saying it can be seen in Codoptic.
  let source = words;
  // Text nested too deep to walk has no diagram this could find, so it goes out as written.
  const spans = (() => { try { return mermaidSpans(words); } catch { return []; } })();
  for (const span of [...spans].reverse()) {
    if (!cids.has(span.source)) source = `${source.slice(0, span.start)}${UNDRAWN_NOTE}\n\n${source.slice(span.start)}`;
  }
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"></head><body style="margin:0;padding:16px"><div style="font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-size:15px;line-height:22px;word-wrap:break-word">${markdownHtml(source, cids)}</div></body></html>`;
  return { text: plainText(source), html };
}

export interface PictureAttachment {
  cid: string;
  filename: string;
  content: Buffer;
  contentType: 'image/png';
}

/**
 * Both parts of a message, with each Mermaid diagram that can be drawn as a picture inside the mail (by `cid`, so no address
 * is loaded). The pictures come back as attachments to send with it. A diagram that cannot be drawn stays as its source.
 */
export async function markdownMailWithPictures(source: string): Promise<{ text: string; html: string; attachments: PictureAttachment[] }> {
  const spans = mermaidSpans(source);
  const drawn = spans.length ? await diagramPictures(spans.map((span) => span.source)) : new Map<string, Buffer | null>();
  const cids = new Map<string, string>();
  const attachments: PictureAttachment[] = [];
  for (const [diagram, png] of drawn) {
    if (!png) continue;
    const number = attachments.length + 1;
    const cid = `diagram-${number}@codoptic`;
    cids.set(diagram, cid);
    attachments.push({ cid, filename: `diagram-${number}.png`, content: png, contentType: 'image/png' });
  }
  return { ...markdownMail(source, cids), attachments };
}
