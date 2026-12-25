import { lookup } from 'node:dns/promises';
import net from 'node:net';

/**
 * Validation for URLs the server is asked to call on the user's behalf (local model endpoints).
 * Loopback and private LAN addresses stay allowed (Ollama, LM Studio, vLLM on another machine are the
 * point of the feature); what is refused is anything that is not plain http(s), embedded credentials,
 * and link-local / cloud-metadata targets, which have no legitimate use here and are the usual SSRF prize.
 */
export function checkOutboundModelUrl(raw: string): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: 'Enter a full URL such as http://localhost:11434/v1.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'Only http and https URLs are allowed.' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'Put the API key in the key field, not in the URL.' };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (isLinkLocalOrMetadataHost(host)) {
    return { ok: false, error: 'Link-local and cloud metadata addresses are not allowed.' };
  }
  return { ok: true, url };
}

const DNS_TIMEOUT_MS = 2_000;

/**
 * The same check, then where the name actually leads: a public name can point at the metadata address (nip.io does it
 * on purpose). A name that does not resolve is let through, as the request itself fails. The name is resolved again
 * when the request is made, so a server that changes its answer between the two is not stopped by this.
 */
export async function checkOutboundModelTarget(raw: string): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  const checked = checkOutboundModelUrl(raw);
  if (!checked.ok) return checked;
  const host = checked.url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return checked;
  let timer: NodeJS.Timeout | undefined;
  const addresses = await Promise.race([
    lookup(host, { all: true }).catch(() => []),
    new Promise<[]>((resolve) => {
      timer = setTimeout(resolve, DNS_TIMEOUT_MS, []);
    }),
  ]);
  clearTimeout(timer);
  return addresses.some(({ address }) => isLinkLocalOrMetadataHost(address.toLowerCase()))
    ? { ok: false, error: 'This name resolves to a link-local or cloud metadata address, which is not allowed.' }
    : checked;
}

function isLinkLocalOrMetadataHost(host: string): boolean {
  if (host === 'metadata.google.internal' || host === 'metadata') return true;
  const candidate = unmapIPv4(host) ?? host;
  if (net.isIPv4(candidate)) return candidate.startsWith('169.254.') || candidate === '0.0.0.0';
  if (net.isIPv6(candidate)) return /^fe[89ab]/.test(candidate) || candidate.startsWith('fd00:ec2:');
  return false;
}

/** IPv4-mapped IPv6 reaches the same host; WHATWG URL normalises ::ffff:1.2.3.4 to ::ffff:102:304, so read both forms. */
function unmapIPv4(host: string): string | undefined {
  const dotted = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted?.[1]) return dotted[1];
  const hex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hex?.[1] || !hex[2]) return undefined;
  const high = parseInt(hex[1], 16);
  const low = parseInt(hex[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}
