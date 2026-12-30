/**
 * The one place a failure becomes words for the person. A message that reads as plain text is kept; anything that looks
 * like a code, a stack, a file path, a status number or a data dump is replaced by the sentence the caller gives, which
 * says what happened and the next step.
 */
const RAW = /\n|\bat\s+\S+\s*\(|\b(?:E[A-Z]{3,}|TypeError|ReferenceError|SyntaxError|RangeError)\b|\bError:|\bundefined\b|\bnull\b|\bfetch failed\b|\b(?:HTTP|status|code)\s*\d{3}\b|\b[45]\d{2}\b|[{}<>\\]|(?:^|\s)\/[\w.@-]+\/|https?:\/\//i;
const LONGEST = 200;

export function plainWords(message: unknown, fallback: string): string {
  if (typeof message !== 'string') return fallback;
  const text = message.replace(/\s+/g, ' ').trim();
  if (!text || text.length > LONGEST || RAW.test(text)) return fallback;
  return text;
}
