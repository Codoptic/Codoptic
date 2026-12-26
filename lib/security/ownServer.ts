/**
 * Codoptic's own address, which nothing the agent runs may reach.
 *
 * A page load from this server hands out the cookie that approves tool calls (approvalAuthority.ts). A script the agent
 * wrote could ask for that page and approve its own calls, and so could the agent's browser by clicking Approve. So the
 * shell sandbox denies connections to this port, and the agent's browser cannot resolve it.
 */

/** The port this server listens on, which Next puts in PORT once it is listening. Null when it is not known (tests). */
export function ownPort(env: Record<string, string | undefined> = process.env): number | null {
  const port = Number(env.PORT);
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : null;
}

/** The phone gateway and its tunnel's status page (lib/remote). Nothing the agent runs has business there either. */
export const PHONE_GATEWAY_PORT = 3290;
export const TUNNEL_STATUS_PORT = 3291;

export function ownPorts(env: Record<string, string | undefined> = process.env): number[] {
  const port = ownPort(env);
  return port === null ? [] : [port, PHONE_GATEWAY_PORT, TUNNEL_STATUS_PORT];
}

function isLoopbackHost(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return name === 'localhost' || name.endsWith('.localhost') || /^127\./.test(name) || name === '0.0.0.0' || name === '::1' || name === '::' || name.startsWith('::ffff:');
}

/** Whether a URL is this server under any of its local names. */
export function isOwnServerUrl(url: string, env: Record<string, string | undefined> = process.env): boolean {
  const ports = ownPorts(env);
  try {
    const parsed = new URL(url);
    const asked = Number(parsed.port || (/^(https|wss):$/.test(parsed.protocol) ? 443 : 80));
    return ports.includes(asked) && isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

/** Chromium's own block, below the page: it also stops a redirect or a socket, which a request filter does not see. */
export function ownServerBrowserArgs(env: Record<string, string | undefined> = process.env): string[] {
  const ports = ownPorts(env);
  if (!ports.length) return [];
  const hosts = ['localhost', '*.localhost', '127.*', '[::1]', '[::ffff:*]', '[::]', '0.0.0.0'];
  return [`--host-resolver-rules=${ports.flatMap((port) => hosts.map((host) => `MAP ${host}:${port} ~NOTFOUND`)).join(',')}`];
}
