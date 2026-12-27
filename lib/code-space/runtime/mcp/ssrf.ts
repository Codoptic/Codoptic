import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import { McpError } from './errors';
import { isOwnServerUrl } from '@/lib/security/ownServer';

/**
 * Outbound requests for remote MCP servers (MCP audit F13). A host is resolved once, every answer must be a public
 * address, and the connection is pinned to the address that was checked, so a second DNS answer cannot move it onto a
 * private host. Redirects are not followed here: the SDK follows same-origin redirects through this function, so each
 * hop is checked again.
 */

const IPV4_DENIED: Array<[number, number]> = [
  [ip4('0.0.0.0'), 8],
  [ip4('10.0.0.0'), 8],
  [ip4('100.64.0.0'), 10],
  [ip4('127.0.0.0'), 8],
  [ip4('169.254.0.0'), 16],
  [ip4('172.16.0.0'), 12],
  [ip4('192.0.0.0'), 24],
  [ip4('192.0.2.0'), 24],
  [ip4('192.168.0.0'), 16],
  [ip4('198.18.0.0'), 15],
  [ip4('198.51.100.0'), 24],
  [ip4('203.0.113.0'), 24],
  [ip4('224.0.0.0'), 4],
  [ip4('240.0.0.0'), 4],
];

function ip4(text: string): number {
  return text.split('.').reduce((acc, part) => acc * 256 + Number(part), 0);
}

function ip4Of(address: string): number | null {
  if (net.isIPv4(address)) return ip4(address);
  return null;
}

function expandV6(address: string): bigint | null {
  if (!net.isIPv6(address)) return null;
  let text = address.split('%')[0] ?? '';
  const tailV4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tailV4) {
    const value = ip4(tailV4[1]!);
    text = text.slice(0, -tailV4[1]!.length) + `${((value >>> 16) & 0xffff).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const missing = 8 - headParts.length - tailParts.length;
  const groups = [...headParts, ...Array(Math.max(0, missing)).fill('0'), ...tailParts];
  if (groups.length !== 8) return null;
  return groups.reduce((acc, group) => (acc << 16n) + BigInt(parseInt(group || '0', 16)), 0n);
}

function inV6(value: bigint, prefix: string, bits: number): boolean {
  const base = expandV6(prefix)!;
  const shift = BigInt(128 - bits);
  return value >> shift === base >> shift;
}

/** True for an address on this computer only: the IPv4 loopback block or IPv6 ::1. */
export function isLoopbackAddress(address: string): boolean {
  const v4 = ip4Of(address);
  if (v4 !== null) return v4 >>> 24 === 127;
  const v6 = expandV6(address);
  return v6 === 1n;
}

/** True only for an address a remote server may be reached at. Anything private, local, link-local or reserved is false. */
export function isPublicAddress(address: string): boolean {
  const v4 = ip4Of(address);
  if (v4 !== null) return !IPV4_DENIED.some(([base, bits]) => v4 >>> (32 - bits) === base >>> (32 - bits));
  const v6 = expandV6(address);
  if (v6 === null) return false;
  const mapped = v6 >> 32n === 0xffffn;
  if (mapped) return isPublicAddress(`${Number((v6 >> 24n) & 0xffn)}.${Number((v6 >> 16n) & 0xffn)}.${Number((v6 >> 8n) & 0xffn)}.${Number(v6 & 0xffn)}`);
  // ::/96 is the old IPv4-compatible form (::127.0.0.1 and ::a9fe:a9fe carry a private IPv4 in the low 32 bits), and it holds ::
  // and ::1 as well. fec0::/10 is the deprecated site-local range (QA pass 3 X-11).
  if (v6 >> 32n === 0n || inV6(v6, 'fec0::', 10)) return false;
  if (inV6(v6, '2001:db8::', 32) || inV6(v6, 'fc00::', 7) || inV6(v6, 'fe80::', 10) || inV6(v6, 'ff00::', 8)) return false;
  if (inV6(v6, '64:ff9b::', 96) || inV6(v6, '100::', 64) || inV6(v6, '2002::', 16)) return false;
  return true;
}

export type LookupAll = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const systemLookup: LookupAll = (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true });

export interface PinnedFetchOptions {
  /** Resolver, injected by tests. Production uses the system resolver. */
  lookup?: LookupAll;
  /** Test-only, set in code and never from configuration: permits plain http and listed local addresses. */
  testing?: { allowHttp: boolean; allowAddress: (address: string) => boolean };
  /**
   * For a server the person added on this computer (scope user): localhost or 127.0.0.1 over http or https, where every answer
   * must be a loopback address. Set by the caller only, never from the configuration file.
   */
  loopback?: boolean;
  /** For reading public web pages: plain http is allowed too. The address rules are the same. */
  publicHttp?: boolean;
  timeoutMs?: number;
}

/** The names a loopback server may be given. Any other name stays public-only, whatever it resolves to. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * A fetch that resolves the host, refuses non-public answers, and connects to the checked address. It does not follow
 * redirects: a 3xx response is returned to the SDK, which checks the next hop through this same function.
 */
export function createPinnedFetch(options: PinnedFetchOptions = {}): (input: string | URL, init?: RequestInit) => Promise<Response> {
  const lookup = options.lookup ?? systemLookup;
  const testing = options.testing;
  const timeoutMs = options.timeoutMs ?? 60_000;
  return async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    // Checked on every request, so a redirect to Codoptic's own port is refused as well.
    if (isOwnServerUrl(url.toString())) throw new McpError('mcp_own_server_denied', 'that address is Codoptic itself');
    const secure = url.protocol === 'https:';
    const loopbackHost = Boolean(options.loopback) && LOOPBACK_HOSTS.has(url.hostname);
    if (!secure && !((testing?.allowHttp || options.publicHttp) && url.protocol === 'http:') && !(loopbackHost && url.protocol === 'http:')) {
      throw new McpError('mcp_scheme_denied', 'remote MCP servers must use https');
    }
    const address = await resolvePublic(url.hostname, lookup, testing?.allowAddress, loopbackHost);
    return new Promise<Response>((resolve, reject) => {
      const transport = secure ? https : http;
      const headers = normalizeHeaders(init.headers);
      const request = transport.request(
        url,
        {
          method: init.method ?? 'GET',
          headers,
          timeout: timeoutMs,
          lookup: (_host, lookupOptions, callback) => {
            if (lookupOptions && (lookupOptions as { all?: boolean }).all) callback(null, [{ address: address.address, family: address.family }] as never, address.family as never);
            else callback(null, address.address, address.family);
          },
        },
        (response) => {
          const status = response.statusCode ?? 502;
          // An open event stream may be quiet for as long as a person takes to answer a question. The caller's own limit bounds the call.
          if (String(response.headers['content-type'] ?? '').startsWith('text/event-stream')) request.setTimeout(0);
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(response.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item);
            else responseHeaders.set(key, value);
          }
          const nullBody = status === 101 || status === 204 || status === 205 || status === 304;
          resolve(new Response(nullBody ? null : (Readable.toWeb(response) as unknown as ReadableStream), { status, headers: responseHeaders }));
        },
      );
      request.on('timeout', () => request.destroy(new McpError('mcp_call_timeout', 'the remote server did not answer in time')));
      request.on('error', (error) => reject(error));
      if (init.signal?.aborted) request.destroy(new Error('aborted'));
      init.signal?.addEventListener('abort', () => request.destroy(new Error('aborted')), { once: true });
      const body = init.body;
      if (body === undefined || body === null) request.end();
      else if (typeof body === 'string' || body instanceof Uint8Array) request.end(body);
      else if (body instanceof URLSearchParams) request.end(body.toString());
      else reject(new McpError('mcp_request_invalid', 'unsupported request body'));
    });
  };
}

async function resolvePublic(
  hostname: string,
  lookup: LookupAll,
  allowAddress?: (address: string) => boolean,
  loopbackHost = false,
): Promise<{ address: string; family: number }> {
  const literal = hostname.replace(/^\[|\]$/g, '');
  const answers = net.isIP(literal) ? [{ address: literal, family: net.isIPv6(literal) ? 6 : 4 }] : await lookup(hostname);
  if (answers.length === 0) throw new McpError('mcp_host_unresolved', 'the remote host did not resolve');
  for (const answer of answers) {
    // A loopback name is checked against the same rule on every resolution: one answer off this computer refuses it.
    if (loopbackHost) {
      if (!isLoopbackAddress(answer.address)) throw new McpError('mcp_address_denied', 'the local server name resolves to an address that is not on this computer');
      continue;
    }
    const allowed = isPublicAddress(answer.address) || (allowAddress?.(answer.address) ?? false);
    if (!allowed) throw new McpError('mcp_address_denied', 'the remote host resolves to a private, local or reserved address');
  }
  return answers[0]!;
}

function normalizeHeaders(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers) return {};
  const result: Record<string, string> = {};
  new Headers(headers).forEach((value, key) => {
    result[key] = value;
  });
  return result;
}
