/**
 * Make model-supplied text safe to splice into DSL source. The DSL is line-oriented: a newline in a
 * name or label starts a new statement, a whitespace-separated ">" or "--" is an edge, "//" starts a
 * comment, and [ ] { } : , are structure. Unsanitised plan text could therefore inject nodes or
 * edges, or break the whole diagram.
 */
const STRUCTURE = /[[\]{}:,]/g;
const EDGE_TOKEN = /(^|\s)(?:<>|=>|--|<|>)(?=\s|$)/g;

function oneLine(value: string): string {
  return value.replace(/[\r\n\u2028\u2029]+/g, ' ');
}

/** Cuts text to length. The cut can turn a word into an edge operator (`a >b` cut after `>`), so operators are taken out again. */
function cutTo(text: string, length: number): string {
  return text.slice(0, length).replace(EDGE_TOKEN, '$1').trim();
}

export function sanitizeDslName(value: string, fallback = 'Unnamed'): string {
  const cleaned = oneLine(value)
    .replace(/\/\//g, '/')
    .replace(STRUCTURE, ' ')
    .replace(EDGE_TOKEN, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return cutTo(cleaned, 56) || fallback;
}

/** A property value inside [k: v, ...]. */
export function sanitizeDslPropValue(value: string): string {
  return oneLine(value).replace(/[[\]{},:]/g, ' ').replace(/\/\//g, '/').replace(/\s+/g, ' ').trim().slice(0, 64);
}

/** Text after an edge's ":" (runs to end of line; the lexer still sees operators there). */
export function sanitizeDslLabel(value: string): string {
  return cutTo(oneLine(value).replace(/\/\//g, '/').replace(STRUCTURE, ' ').replace(EDGE_TOKEN, '$1').replace(/\s+/g, ' ').trim(), 80);
}

/** Text inside a // comment line. */
export function sanitizeDslComment(value: string): string {
  return oneLine(value).replace(/\s+/g, ' ').trim().slice(0, 300);
}
