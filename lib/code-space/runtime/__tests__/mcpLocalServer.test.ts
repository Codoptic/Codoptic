import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { HttpServerSpec } from '../mcp/configFile';
import { McpSession } from '../mcp/session';

/** A server on this computer is reachable only when the person added it themself: a repository's file never reaches localhost. */
const servers: http.Server[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.close(); });

async function hits(scope: HttpServerSpec['scope']): Promise<number> {
  let count = 0;
  const server = http.createServer((_request, response) => { count += 1; response.writeHead(500).end(); });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const session = new McpSession({ transport: 'http', name: 'here', scope, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, headers: {}, timeoutMs: 3_000 });
  await session.start().catch(() => undefined);
  await session.close().catch(() => undefined);
  return count;
}

describe('a tool server on this computer', () => {
  it('is reached when the person added it', async () => expect(await hits('user')).toBeGreaterThan(0));
  it('is never reached for a project or a plugin', async () => expect([await hits('project'), await hits('plugin')]).toEqual([0, 0]));
});
