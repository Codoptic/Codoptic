import { cardCsp } from './csp';
import { MAX_CARD_HTML_BYTES } from './constants';

/**
 * The full document for a card's frame: the card's own CSP first, then the card's HTML in the body. The host injects no script
 * of its own: a card speaks the MCP Apps wire format itself (messages.ts), so a card written to the specification works
 * unchanged. Two things the card wrote are removed, because they could move the frame without the host seeing it: a refresh
 * and a base address. Navigation of the frame is also stopped by the page's frame-src policy (next.config.mjs).
 */
export function cardDocument(html: string, hosts: readonly string[]): { ok: true; srcDoc: string } | { ok: false; reason: string } {
  const bytes = new TextEncoder().encode(html).length;
  // A view never asks for a password: the app's own sign-in is the only place for one (T7). Static fields are refused here;
  // a field the view makes later is the one gap, and the person is told in the card's name line.
  if (/<input\b[^>]*type\s*=\s*["']?\s*password/i.test(html)) return { ok: false, reason: 'This app view asks for a password, so it is not shown. Sign in through the app instead.' };
  if (bytes > MAX_CARD_HTML_BYTES) return { ok: false, reason: `The app view is larger than ${MAX_CARD_HTML_BYTES / 1024 / 1024} MB, so it is not shown.` };
  const body = html
    .replace(/<meta[^>]*http-equiv\s*=\s*["']?refresh[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '');
  const csp = cardCsp(hosts).replace(/"/g, '&quot;');
  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"></head><body>${body}</body></html>`;
  return { ok: true, srcDoc };
}
