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

/**
 * The plain-words reason for a failed turn or check. A status code is never shown; the cause and the next step are. A message
 * already in plain words is kept, so a reason the service gives in words reaches the person as it is.
 */
export function explainFailure(error: unknown, fallback = "Tic could not finish that. Try again in a moment."): string {
  const status = (error as { status?: number } | null)?.status;
  const message = error instanceof Error ? error.message : undefined;
  if (status === 429 || /rate limit|too many requests/i.test(message ?? '')) return 'The model is busy right now. Tic waits and tries again.';
  if (status === 404 || /\b404\b|can call/i.test(message ?? '')) return 'The model Tic is set to use is not available on this account. Choose another model in Settings, then ask again.';
  if (status === 401 || status === 403) return 'The model service refused this account. Check its key in Settings.';
  if (status !== undefined && status >= 500) return 'The model service is having trouble. Tic waits and tries again.';
  return plainWords(message, fallback);
}
