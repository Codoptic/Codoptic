import { readFileSync } from 'node:fs';
import path from 'node:path';

/** The per-launch API token: env first, then the file the server wrote (mode 0600). */
export function loadApiToken(): string {
  const pinned = process.env.CODOPTIC_API_TOKEN?.trim();
  if (pinned) return pinned;
  const file = process.env.CODOPTIC_API_TOKEN_FILE || path.join(process.cwd(), '.codoptic-cache', 'api-token');
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

export function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = loadApiToken();
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

const approvalCookies = new Map<string, string>();

/** Forget the cookies kept for approvals (a test, or a server that restarted and so has a new nonce). */
export function resetApprovalHeaders(): void {
  approvalCookies.clear();
}

/**
 * Headers for the approve and reject routes. Those routes need more than the API token (audit API-H1): the approval
 * cookie the page is given on load, and a same-origin header. A probe is a test client of the app under test, so it
 * loads the page as a browser does, keeps the cookie, and sends both. Never used for the agent's own shell, which the
 * shell policy keeps away from these routes.
 */
export async function approvalHeaders(baseUrl: string, extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const base = authHeaders(extra);
  let cookie = approvalCookies.get(baseUrl);
  if (cookie === undefined) {
    try {
      const response = await fetch(`${baseUrl}/`, { headers: { 'Sec-Fetch-Dest': 'document', Accept: 'text/html' }, redirect: 'manual' });
      const found = response.headers.getSetCookie().map((line) => line.split(';')[0]!.trim()).find((pair) => pair.startsWith('codoptic_approval='));
      await response.arrayBuffer().catch(() => undefined);
      cookie = found ?? '';
    } catch {
      return base;
    }
    approvalCookies.set(baseUrl, cookie);
  }
  return cookie ? { ...base, Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' } : base;
}
