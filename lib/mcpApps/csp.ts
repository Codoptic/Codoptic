/**
 * The Content-Security-Policy of one card. Nothing is allowed unless a card declared it: no network, no frames, no forms,
 * no objects. Scripts and styles may be inline, because a card is one page; they cannot reach anything outside it.
 * Hosts come from the person's approval only (see frameGuard.ts), never from the card's own text.
 *
 * Known limit: WebRTC. No policy covers it (Chromium ignores the webrtc directive), and a script that removes it from the card's
 * window is got round by a nested inline page or a page built in memory (scripts/mcp-apps-lab/frameEscapeCheck.mjs tries each).
 * So a card can send packets of its own. What it could send is what its app gave it, and the sender's network address; nothing
 * of Codoptic's or of another app's is in the frame. Keep it that way: never put more in a card than its own tool's data.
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
