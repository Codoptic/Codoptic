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

function isLoopbackHost(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return name === 'localhost' || name.endsWith('.localhost') || /^127\./.test(name) || name === '0.0.0.0' || name === '::1' || name === '::' || name.startsWith('::ffff:');
}

/** Whether a URL is this server under any of its local names. */
export function isOwnServerUrl(url: string, env: Record<string, string | undefined> = process.env): boolean {
  const port = ownPort(env);
  if (port === null) return false;
  try {
    const parsed = new URL(url);
    const asked = Number(parsed.port || (/^(https|wss):$/.test(parsed.protocol) ? 443 : 80));
    return asked === port && isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

/** Chromium's own block, below the page: it also stops a redirect or a socket, which a request filter does not see. */
export function ownServerBrowserArgs(env: Record<string, string | undefined> = process.env): string[] {
  const port = ownPort(env);
  if (port === null) return [];
  const hosts = ['localhost', '*.localhost', '127.*', '[::1]', '0.0.0.0'];
  return [`--host-resolver-rules=${hosts.map((host) => `MAP ${host}:${port} ~NOTFOUND`).join(',')}`];
}
