import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expandServerSpec, parseMcpConfig, type HttpServerSpec } from '../mcp/configFile';
import { expandTemplates } from '../mcp/envTemplate';
import { McpError } from '../mcp/errors';
import { createPinnedFetch } from '../mcp/ssrf';

// Configuration rules for remote and local servers (MCP audit F13, F19, section 5 of the plugin study): ${VAR} templates
// are filled at start and checked again, a plain-http server is only the person's own one on this computer, and this
// application's own port is never reachable through a server.

let savedPort: string | undefined;
beforeEach(() => {
  savedPort = process.env.PORT;
  delete process.env.PORT;
});
afterEach(() => {
  if (savedPort === undefined) delete process.env.PORT;
  else process.env.PORT = savedPort;
});

function parse(config: unknown, scope: 'project' | 'user' = 'project') {
  return parseMcpConfig(JSON.stringify({ mcpServers: config }), scope);
}

describe('${VAR} and ${VAR:-default} templates', () => {
  it('accepts templates in the url, headers, command, arguments and env', () => {
    const result = parse({
      docs: { url: 'https://${DOCS_HOST}/mcp', headers: { authorization: 'Bearer ${DOCS_TOKEN}' } },
      local: { command: '${SERVER_BIN}', args: ['--level=${LEVEL:-info}'], env: { REGION: '${REGION:-eu}' } },
    });
    expect(result.ok).toBe(true);
  });

  it('reads a templated port and host in a local address the person added', () => {
    expect(parse({ a: { url: 'http://127.0.0.1:${FX_PORT}/mcp' } }, 'user').ok).toBe(true);
    expect(parse({ a: { url: 'https://${DOCS_HOST}/mcp' } }, 'project').ok).toBe(true);
  });

  it('refuses a template that is not complete, naming no value', () => {
    const result = parse({ docs: { url: 'https://docs.example.test/${PATH' } });
    expect(result).toMatchObject({ ok: false, code: 'mcp_config_invalid' });
  });

  it('fills a template from the environment, and uses the default when it is unset or empty', () => {
    expect(expandTemplates('a-${X}-${Y:-fallback}-${Z:-}', { X: 'one', Y: '', Z: undefined })).toEqual({ ok: true, value: 'a-one-fallback-' });
  });

  it('fails the server with the variable name, and never a value, when a variable is missing', () => {
    const { servers } = { servers: parseOk({ docs: { url: 'https://docs.example.test/mcp', headers: { authorization: 'Bearer ${DOCS_TOKEN}' } } }) };
    const result = expandServerSpec(servers[0]!, {});
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('mcp_env_missing');
      expect(result.reason).toContain('DOCS_TOKEN');
      expect(result.reason).not.toContain('Bearer');
    }
  });

  it('refuses a variable before the scheme, so the connection kind is always written out', () => {
    expect(parse({ docs: { url: '${DOCS_BASE}/mcp' } })).toMatchObject({ ok: false, code: 'mcp_scheme_denied' });
  });

  it('checks the filled url again, so a variable cannot add a user name or password to the address', () => {
    const [spec] = parseOk({ docs: { url: 'https://${DOCS_HOST}/mcp' } }, 'project');
    const result = expandServerSpec(spec!, { DOCS_HOST: 'admin:secret@docs.example.test' });
    expect(result).toMatchObject({ ok: false, code: 'mcp_config_invalid' });
  });

  it('refuses a filled header value that would split a request', () => {
    const [spec] = parseOk({ docs: { url: 'https://docs.example.test/mcp', headers: { 'x-a': '${V}' } } });
    const result = expandServerSpec(spec!, { V: 'one\r\nX-Evil: 1' });
    expect(result).toMatchObject({ ok: false, code: 'mcp_config_invalid' });
  });

  it('fills a local command and its arguments, and checks the program again', () => {
    const [spec] = parseOk({ local: { command: '${SERVER_BIN}', args: ['--level=${LEVEL:-info}'] } });
    const ok = expandServerSpec(spec!, { SERVER_BIN: '/usr/local/bin/tool' });
    expect(ok).toMatchObject({ ok: true, spec: { command: '/usr/local/bin/tool', args: ['--level=info'] } });
    const bad = expandServerSpec(spec!, { SERVER_BIN: 'tool; rm -rf ~' });
    expect(bad).toMatchObject({ ok: false, code: 'mcp_command_invalid' });
  });
});

function parseOk(config: unknown, scope: 'project' | 'user' = 'project') {
  const result = parse(config, scope);
  if (!result.ok) throw new Error(`expected the configuration to parse: ${result.reason}`);
  return result.servers;
}

describe('plain http on this computer (the person\'s own server only)', () => {
  it('accepts localhost and 127.0.0.1 over http for a server the person added to their own file', () => {
    expect(parse({ a: { url: 'http://localhost:9123/mcp' } }, 'user').ok).toBe(true);
    expect(parse({ a: { url: 'http://127.0.0.1:9123/mcp' } }, 'user').ok).toBe(true);
  });

  it('refuses the same address in a project file, whoever wrote it', () => {
    expect(parse({ a: { url: 'http://127.0.0.1:9123/mcp' } }, 'project')).toMatchObject({ ok: false, code: 'mcp_scheme_denied' });
  });

  it('refuses another private address or a public name over http, even in the person\'s file', () => {
    expect(parse({ a: { url: 'http://192.168.1.10/mcp' } }, 'user')).toMatchObject({ ok: false, code: 'mcp_scheme_denied' });
    expect(parse({ a: { url: 'http://docs.example.test/mcp' } }, 'user')).toMatchObject({ ok: false, code: 'mcp_scheme_denied' });
  });

  it('refuses this application\'s own port, even on localhost', () => {
    process.env.PORT = '3000';
    expect(parse({ a: { url: 'http://127.0.0.1:3000/mcp' } }, 'user')).toMatchObject({ ok: false, code: 'mcp_own_server_denied' });
  });

  it('refuses this application\'s own port through the pinned fetch, on every request', async () => {
    process.env.PORT = '3000';
    const fetch = createPinnedFetch({ loopback: true, lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
    await expect(fetch('http://localhost:3000/mcp')).rejects.toMatchObject({ code: 'mcp_own_server_denied' });
  });
});

describe('settings for one server', () => {
  it('reads disabled, and refuses a value that is not true or false', () => {
    const [off] = parseOk({ a: { url: 'https://docs.example.test/mcp', disabled: true } });
    expect(off).toMatchObject({ disabled: true });
    expect(parse({ a: { url: 'https://docs.example.test/mcp', disabled: 'yes' } })).toMatchObject({ ok: false, code: 'mcp_config_invalid' });
  });

  it('reads the oauth settings of a remote server', () => {
    const [spec] = parseOk({ a: { url: 'https://docs.example.test/mcp', oauth: { clientId: 'pre-registered', callbackPort: 8765, scope: 'docs:read docs:write' } } });
    expect((spec as HttpServerSpec).oauth).toEqual({ clientId: 'pre-registered', callbackPort: 8765, scope: 'docs:read docs:write' });
  });

  it('refuses oauth settings it does not know, a port outside the unprivileged range, and oauth on a local program', () => {
    expect(parse({ a: { url: 'https://docs.example.test/mcp', oauth: { secret: 'x' } } })).toMatchObject({ ok: false, code: 'mcp_config_invalid' });
    expect(parse({ a: { url: 'https://docs.example.test/mcp', oauth: { callbackPort: 80 } } })).toMatchObject({ ok: false, code: 'mcp_config_invalid' });
    expect(parse({ a: { command: 'node', oauth: { clientId: 'x' } } })).toMatchObject({ ok: false, code: 'mcp_config_invalid' });
  });

  it('refuses the SSE and WebSocket transports by name', () => {
    expect(parse({ a: { type: 'sse', url: 'https://docs.example.test/sse' } })).toMatchObject({ ok: false, code: 'mcp_transport_unsupported' });
    expect(parse({ a: { type: 'ws', url: 'wss://docs.example.test/ws' } })).toMatchObject({ ok: false, code: 'mcp_transport_unsupported' });
  });
});

describe('pinned fetch for a server on this computer', () => {
  let local: http.Server;
  let port: number;

  beforeEach(async () => {
    local = http.createServer((_request, response) => response.writeHead(204).end());
    await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', () => resolve()));
    port = (local.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => local.close(() => resolve()));
  });

  const loopbackLookup = async () => [{ address: '127.0.0.1', family: 4 }];

  it('reaches a server the person added, by its localhost name, when every answer is on this computer', async () => {
    const fetch = createPinnedFetch({ loopback: true, lookup: loopbackLookup });
    const response = await fetch(`http://localhost:${port}/mcp`);
    expect(response.status).toBe(204);
  });

  it('refuses plain http to a name without the loopback allowance', async () => {
    const fetch = createPinnedFetch({ lookup: loopbackLookup });
    await expect(fetch(`http://localhost:${port}/mcp`)).rejects.toMatchObject({ code: 'mcp_scheme_denied' });
  });

  it('refuses a loopback name whose answer is a public address', async () => {
    const fetch = createPinnedFetch({ loopback: true, lookup: async () => [{ address: '93.184.216.34', family: 4 }] });
    await expect(fetch(`http://localhost:${port}/mcp`)).rejects.toMatchObject({ code: 'mcp_address_denied' });
  });

  it('does not extend the allowance to any other name', async () => {
    const fetch = createPinnedFetch({ loopback: true, lookup: loopbackLookup });
    await expect(fetch(`http://docs.example.test:${port}/mcp`)).rejects.toMatchObject({ code: 'mcp_scheme_denied' });
  });

  it('keeps the error type for a refused address', async () => {
    const fetch = createPinnedFetch({ lookup: async () => [{ address: '10.0.0.5', family: 4 }] });
    const error = await fetch('https://docs.example.test/mcp').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(McpError);
  });
});
