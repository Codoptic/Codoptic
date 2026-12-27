import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HttpServerSpec, StdioServerSpec } from '../mcp/configFile';
import { createPinnedFetch } from '../mcp/ssrf';
import { McpSession } from '../mcp/session';

// The client negotiates the revision on connect: a 2026-07-28 server is spoken to in its own revision, and a server that
// only knows the 2025 handshake is still reached over initialize (MCP client move, step 1). Both run as real child processes.

const DIR = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__');
const sessions: McpSession[] = [];
const servers: http.Server[] = [];

/** A 2026-07-28 server over streamable HTTP on 127.0.0.1: one JSON reply per request, the same tools as the stdio fixture. */
async function modernHttp(): Promise<string> {
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const message = JSON.parse(body || '{}') as { id?: number; method?: string; params?: { arguments?: { text?: string } } };
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const base = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
      const results: Record<string, unknown> = {
        'server/discover': { supportedVersions: ['2026-07-28', '2025-11-25'], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'modern-http', version: '1.0.0' } },
        'tools/list': { tools: [{ name: 'echo', description: 'Echo the text back.', inputSchema: { type: 'object', properties: {} } }] },
        'tools/call': { content: [{ type: 'text', text: `modern:${message.params?.arguments?.text ?? ''}` }] },
        ping: {},
      };
      const found = message.method ? results[message.method] : undefined;
      const result = found && typeof found === 'object' ? { ...base, ...found } : undefined;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(result ? { jsonrpc: '2.0', id: message.id, result } : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'method not found' } }));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
}

function spec(script: string, mode = 'benign'): StdioServerSpec {
  return {
    name: 'fixture',
    scope: 'project',
    transport: 'stdio',
    command: process.execPath,
    args: [path.join(DIR, script)],
    env: { FIXTURE_MODE: mode },
    timeoutMs: 8000,
  };
}

function open(server: StdioServerSpec): McpSession {
  const session = new McpSession(server);
  sessions.push(session);
  return session;
}

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

describe('protocol revisions over stdio', () => {
  it('speaks the 2026-07-28 revision with a server that offers it', async () => {
    const session = open(spec('modernServer.mjs'));
    await session.start();
    expect(session.protocolVersion).toBe('2026-07-28');
    const { tools, rejected } = await session.listTools();
    expect(rejected).toEqual([]);
    expect(tools.map((tool) => tool.name)).toEqual(['echo']);
    const outcome = await session.callTool('echo', { text: 'hi' });
    expect(outcome.isError).toBe(false);
    expect(outcome.text).toBe('modern:hi');
  });

  it('puts a 2026-07-28 server’s question to the person and finishes the call with the answer, or declines it', async () => {
    const session = open(spec('modernServer.mjs'));
    await session.start();
    const asked: string[] = [];
    const answered = await session.callTool('echo', { text: 'ask me' }, { onQuestion: async ({ message }) => { asked.push(message); return { action: 'accept', content: { colour: 'green' } }; } });
    expect(asked).toEqual(['Which colour?']);
    expect(answered.text).toBe('accept:green:state-1');
    // Nobody to ask: it is declined, never filled in.
    expect((await session.callTool('echo', { text: 'ask me' })).text).toBe('decline:none:state-1');
  });

  it('still reaches a server that only speaks the 2025-11-25 handshake', async () => {
    const session = open(spec('stdioServer.mjs'));
    await session.start();
    expect(session.protocolVersion).toBe('2025-11-25');
    const { tools } = await session.listTools();
    expect(tools.length).toBeGreaterThan(0);
    const outcome = await session.callTool(tools[0]?.name ?? '', { text: 'legacy' });
    expect(outcome.text).toContain('legacy');
  });

  it('speaks the 2026-07-28 revision over streamable HTTP, through the same loopback-only test seam as the HTTP tests', async () => {
    const url = await modernHttp();
    const server: HttpServerSpec = { transport: 'http', name: 'fixture', scope: 'project', url, headers: {}, timeoutMs: 5000 };
    const fetch = createPinnedFetch({
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      testing: { allowHttp: true, allowAddress: (address) => address === '127.0.0.1' },
    });
    const session = new McpSession(server, { fetch });
    sessions.push(session);
    await session.start();
    expect(session.protocolVersion).toBe('2026-07-28');
    const { tools } = await session.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['echo']);
    expect((await session.callTool('echo', { text: 'http' })).text).toBe('modern:http');
  });
});
