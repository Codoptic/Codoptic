/**
 * Local-app request guard for every /api route.
 *
 * Codoptic's API can run shell commands, write and delete files, and approve agent
 * tool calls. It is meant for the developer's own browser tab only, so:
 *
 * 1. Host must be a loopback name (or listed in CODOPTIC_ALLOWED_HOSTS). This stops DNS
 *    rebinding, where evil.example resolves to 127.0.0.1 and the page calls the API.
 * 2. A browser request must be same-origin: `Sec-Fetch-Site: cross-site|same-site` or an
 *    `Origin` whose host differs from Host is refused. This stops CSRF, including
 *    "simple" text/plain POSTs that skip the CORS preflight.
 *
 * Non-browser local clients (curl, scripts, tests) send neither header and are allowed:
 * they already run as the local user.
 */
export interface GuardInput {
  method: string;
  host: string | null;
  origin: string | null;
  secFetchSite: string | null;
  allowedHosts?: string;
}

export interface GuardResult {
  ok: boolean;
  status?: number;
  reason?: string;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0']);

function hostname(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith('[')) return trimmed.slice(0, trimmed.indexOf(']') + 1);
  return trimmed.split(':')[0] ?? '';
}

export function checkLocalRequest(input: GuardInput): GuardResult {
  const extra = new Set(
    (input.allowedHosts ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
  const host = input.host ? hostname(input.host) : '';
  if (!host || (!LOOPBACK.has(host) && !host.endsWith('.localhost') && !extra.has(host))) {
    return { ok: false, status: 403, reason: `Host "${input.host ?? ''}" is not allowed. Codoptic only serves localhost; add trusted hosts to CODOPTIC_ALLOWED_HOSTS.` };
  }
  const site = input.secFetchSite?.toLowerCase();
  if (site === 'cross-site' || site === 'same-site') {
    return { ok: false, status: 403, reason: 'Cross-site requests to the Codoptic API are refused.' };
  }
  if (input.origin && input.origin !== 'null') {
    let originHost = '';
    try {
      originHost = new URL(input.origin).host.toLowerCase();
    } catch {
      return { ok: false, status: 403, reason: 'Malformed Origin header.' };
    }
    if (originHost !== (input.host ?? '').toLowerCase()) {
      return { ok: false, status: 403, reason: `Origin ${input.origin} does not match this Codoptic server.` };
    }
  } else if (input.origin === 'null' && input.method !== 'GET' && input.method !== 'HEAD') {
    // Sandboxed iframes and file:// pages send Origin: null.
    return { ok: false, status: 403, reason: 'Requests from opaque origins are refused.' };
  }
  return { ok: true };
}
