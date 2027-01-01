/**
 * Mail and Teams bodies are HTML. They become plain text here, and anything a person could not see is left out:
 * elements hidden by style (display:none, visibility:hidden, font-size:0, opacity:0, mso-hide:all), the hidden attribute, scripts,
 * styles, head and comments (including Outlook's conditional blocks). Text that was left out is counted, and the answer says so.
 * The text is the other person's writing: callers mark it untrusted.
 */
const VOID = new Set(['br', 'img', 'hr', 'meta', 'link', 'input', 'wbr', 'col', 'source']);
const BLOCK = new Set(['p', 'div', 'tr', 'li', 'ul', 'ol', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'section', 'article']);
const DROP = new Set(['script', 'style', 'head', 'title', 'noscript', 'template', 'iframe', 'object']);
const HIDDEN_STYLE = /(display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(px|pt)?\s*(;|$|")|opacity\s*:\s*0(\.0+)?\s*(;|$|")|mso-hide\s*:\s*all)/i;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…' };

/** Decodes the entities mail uses. Unknown names are left as they are. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

export interface HtmlText {
  text: string;
  /** How many hidden elements were left out (so the answer can say some text was not shown). */
  hiddenLeftOut: number;
}

export function htmlToText(html: string): HtmlText {
  // Conditional comments (Outlook's <!--[if mso]> blocks) and comments go first, with what they hold.
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, '');
  const tags = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
  let out = '';
  let hiddenLeftOut = 0;
  // The stack holds open elements; `hidden` means the element or an ancestor is hidden, `drop` means it is skipped with its text.
  const stack: Array<{ name: string; hidden: boolean; drop: boolean }> = [];
  const inDrop = () => stack.some((e) => e.drop);
  const inHidden = () => stack.some((e) => e.hidden);
  let last = 0;
  const addText = (raw: string) => {
    if (inDrop()) return;
    if (inHidden()) {
      if (raw.trim()) hiddenLeftOut += 1;
      return;
    }
    out += decodeEntities(raw);
  };
  let match: RegExpExecArray | null;
  while ((match = tags.exec(cleaned))) {
    addText(cleaned.slice(last, match.index));
    last = tags.lastIndex;
    const closing = match[1] === '/';
    const name = (match[2] ?? '').toLowerCase();
    const attrs = match[3] ?? '';
    if (closing) {
      // Close the nearest open element with this name, and everything opened inside it.
      const at = stack.map((e) => e.name).lastIndexOf(name);
      if (at >= 0) stack.splice(at);
      if (BLOCK.has(name) || name === 'tr') out += '\n';
      continue;
    }
    const selfClosing = /\/\s*$/.test(attrs) || VOID.has(name);
    if (name === 'br') {
      if (!inDrop() && !inHidden()) out += '\n';
      continue;
    }
    if (name === 'td' || name === 'th') {
      if (!inDrop() && !inHidden()) out += '\t';
      continue;
    }
    const style = /style\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
    const styleText = style ? (style[2] ?? style[3] ?? '') : '';
    const hiddenHere = /\shidden(\s|=|$)/i.test(` ${attrs}`) || HIDDEN_STYLE.test(styleText);
    if (!selfClosing) stack.push({ name, hidden: hiddenHere || inHidden(), drop: DROP.has(name) || inDrop() });
    if (!inDrop() && !inHidden() && BLOCK.has(name)) out += '\n';
  }
  addText(cleaned.slice(last));
  const text = out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \u00a0]{2,}/g, ' ')
    .trim();
  return { text, hiddenLeftOut };
}
