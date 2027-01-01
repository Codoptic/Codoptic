import { MAX_NETWORK_HOSTS } from './constants';
import { safeHost } from './csp';

/**
 * The network addresses a view declares (_meta.ui.csp: connectDomains and resourceDomains) and the check each one passes before the
 * person is asked. Only https addresses of public names: no wildcard, no path, no port, no user name, no address of a machine on
 * the local network, and no bare public suffix (the list below is short and partial). Client-safe: no Node imports.
 */
const PUBLIC_SUFFIXES = new Set(['co.uk', 'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'github.io', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'herokuapp.com', 'appspot.com', 'azurewebsites.net']);

export function networkHostOf(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 300 || value.includes('*')) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  const host = safeHost(url.hostname);
  if (!host || PUBLIC_SUFFIXES.has(host)) return null;
  return host;
}

/** The hosts a view declares, checked one by one: a value that fails is dropped, and the list is kept short. */
export function declaredHosts(csp: unknown): string[] {
  if (!csp || typeof csp !== 'object') return [];
  const record = csp as Record<string, unknown>;
  const values = [...(Array.isArray(record.connectDomains) ? record.connectDomains : []), ...(Array.isArray(record.resourceDomains) ? record.resourceDomains : [])];
  const hosts = values.map(networkHostOf).filter((host): host is string => host !== null);
  return [...new Set(hosts)].slice(0, MAX_NETWORK_HOSTS);
}
