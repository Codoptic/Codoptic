/**
 * Refuses any URL that is not public http(s). Lives here, not in freeRouterTools, so the research engine can use it
 * without importing the tool file it is called from. Defence in depth: FreeRouter's extract route applies the same rules.
 */
export function assertPublicUrl(raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`Only http(s) URLs are allowed, got ${url.protocol}`);
  if (url.username || url.password) throw new Error('URLs with credentials are not allowed.');
  // "localhost." (trailing dot) is the same host as "localhost".
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const isIPv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const isIPv6 = host.includes(':');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.') && !host.includes(':') ||
    (isIPv4 && /^(127\.|10\.|0\.|169\.254\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host)) ||
    (isIPv4 && /^172\.(1[6-9]|2\d|3[01])\./.test(host)) ||
    host === '::1' ||
    // The unspecified address "::" reaches this machine on many stacks (audit L1), as 0.0.0.0 does.
    host === '::' ||
    // Only an IPv6 literal can be fc00::/7 or fe80::/10; a name such as fdic.gov must not match.
    (isIPv6 && /^(fc|fd|fe[89ab])/.test(host)) ||
    host.startsWith('::ffff:')
  ) {
    throw new Error(`Refusing to fetch a private or local address: ${host}`);
  }
}
