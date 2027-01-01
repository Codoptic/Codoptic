/**
 * The Content-Security-Policy of one card. Nothing is allowed unless a card declared it: no network, no frames, no forms,
 * no objects. Scripts and styles may be inline, because a card is one page; they cannot reach anything outside it.
 * Hosts come from the person's approval only (see frameGuard.ts), never from the card's own text.
 */
const HOST = /^(?=.{1,253}$)(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export function safeHost(host: string): string | null {
  const lower = host.trim().toLowerCase();
  if (!HOST.test(lower)) return null;
  // Public dotted names only: no addresses, no local names.
  if (/^\d+(\.\d+){3}$/.test(lower) || lower.endsWith('.local') || lower.endsWith('.internal')) return null;
  return lower;
}

export function cardCsp(hosts: readonly string[] = []): string {
  const sources = [...new Set(hosts.map(safeHost).filter((h): h is string => h !== null).map((h) => `https://${h}`))];
  const list = sources.join(' ');
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    `img-src data: blob:${list ? ` ${list}` : ''}`,
    `font-src data:${list ? ` ${list}` : ''}`,
    "media-src data: blob:",
    list ? `connect-src ${list}` : "connect-src 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
  ].join('; ');
}
