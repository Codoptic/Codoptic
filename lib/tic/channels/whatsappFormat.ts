/**
 * Tic's replies as WhatsApp writes them: *bold*, _italic_, ~strike~ and ``` for code. WhatsApp has no headings or links, so a
 * heading becomes bold and a link keeps its address in brackets. Code blocks are kept exactly as written.
 */

/** WhatsApp takes long messages, but a shorter piece reads better on a phone and fails less often. */
export const WHATSAPP_PIECE = 3_500;

const FENCE = /```[\s\S]*?```/g;
const BOLD_MARK = '\u0001';
const BOLD_END = '\u0002';

/** Converts the words of one reply from Markdown to WhatsApp's own marks. Fenced code is left as it is. */
export function toWhatsApp(markdown: string): string {
  const parts: string[] = [];
  let last = 0;
  for (const match of markdown.matchAll(FENCE)) {
    parts.push(plainMarks(markdown.slice(last, match.index)), match[0]);
    last = (match.index ?? 0) + match[0].length;
  }
  parts.push(plainMarks(markdown.slice(last)));
  return parts.join('');
}

function plainMarks(text: string): string {
  return text
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
    .replace(/^#{1,6}[ \t]+(.+)$/gm, `${BOLD_MARK}$1${BOLD_END}`)
    .replace(/\*\*([^\n]+?)\*\*/g, `${BOLD_MARK}$1${BOLD_END}`)
    .replace(/__([^\n]+?)__/g, `${BOLD_MARK}$1${BOLD_END}`)
    .replace(/~~([^\n]+?)~~/g, '~$1~')
    .replace(/(^|[^*\w])\*(?![\s*])([^*\n]+?)\*(?!\w)/g, '$1_$2_')
    .replace(/`([^`\n]+)`/g, '```$1```')
    .replaceAll(BOLD_MARK, '*')
    .replaceAll(BOLD_END, '*');
}

/**
 * Cuts text into pieces that each fit. Breaks fall between paragraphs, then between lines, and only as a last resort inside a
 * line. A code block cut across pieces is closed at the end of one and opened again at the start of the next.
 */
export function splitWhatsApp(text: string, limit = WHATSAPP_PIECE): string[] {
  const pieces: string[] = [];
  let current = '';
  const flush = () => {
    if (current.trim()) pieces.push(current.replace(/\s+$/, ''));
    current = '';
  };
  const add = (block: string) => {
    if (current && current.length + 2 + block.length > limit) flush();
    current = current ? `${current}\n\n${block}` : block;
  };
  for (const paragraph of text.split(/\n{2,}/)) {
    if (paragraph.length <= limit) {
      add(paragraph);
      continue;
    }
    for (const line of paragraph.split('\n')) {
      for (let at = 0; at < line.length; at += limit) {
        const slice = line.slice(at, at + limit);
        if (current && current.length + 1 + slice.length > limit) flush();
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
