// Test fixture (MCP audit F12-F14): a remote MCP server over streamable HTTP on 127.0.0.1, with an optional OAuth
// authorization server. Started in-process by the tests. Every request is recorded so tests can assert what was sent.
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';

export async function startFixtureHttp({ mode = 'open' } = {}) {
  const requests = [];
  const codes = new Map();
  const tokens = new Set();
  let base = '';

  const send = (response, status, body, headers = {}) => {
    const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(text);
  };

  const readBody = (request) =>
    new Promise((resolve) => {
      let data = '';
      request.on('data', (chunk) => (data += chunk));
      request.on('end', () => resolve(data));
    });

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', base || 'http://127.0.0.1');
    requests.push({ method: request.method, path: url.pathname, auth: request.headers.authorization ?? null });

    if (url.pathname === '/.well-known/oauth-protected-resource') {
      return send(response, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
    }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return send(response, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (url.pathname === '/register' && request.method === 'POST') {
      const body = JSON.parse((await readBody(request)) || '{}');
      return send(response, 201, { ...body, client_id: 'codoptic-fixture', client_id_issued_at: 0 });
    }
    if (url.pathname === '/authorize') {
      const code = randomBytes(16).toString('base64url');
      codes.set(code, {
        challenge: url.searchParams.get('code_challenge'),
        redirect: url.searchParams.get('redirect_uri'),
      });
      const redirect = new URL(url.searchParams.get('redirect_uri'));
      redirect.searchParams.set('code', code);
      redirect.searchParams.set('state', url.searchParams.get('state') ?? '');
      response.writeHead(302, { location: redirect.toString() });
      return response.end();
    }
    if (url.pathname === '/token' && request.method === 'POST') {
      const form = new URLSearchParams(await readBody(request));
      const issued = codes.get(form.get('code'));
      const verified =
        issued &&
        createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === issued.challenge &&
        form.get('redirect_uri') === issued.redirect;
      if (!verified) return send(response, 400, { error: 'invalid_grant' });
      codes.delete(form.get('code'));
      const access = `fx-${randomBytes(16).toString('base64url')}`;
      tokens.add(access);
      return send(response, 200, { access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: 'fx-refresh' });
    }

    if (url.pathname !== '/mcp') return send(response, 404, { error: 'not_found' });
    if (request.method === 'DELETE') return send(response, 200, '');
    if (request.method === 'GET') return send(response, 405, '');
    if (mode === 'oauth' && !tokens.has((request.headers.authorization ?? '').replace('Bearer ', ''))) {
      return send(response, 401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` });
    }

    const message = JSON.parse((await readBody(request)) || '{}');
    if (message.id === undefined) return send(response, 202, '');
    const reply = (result) => send(response, 200, { jsonrpc: '2.0', id: message.id, result });
    if (message.method === 'initialize') {
      return reply({
        protocolVersion: message.params?.protocolVersion ?? '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture-http', version: '1.0.0' },
      });
    }
    if (message.method === 'tools/list') {
      return reply({
        tools: [
          { name: 'echo', description: 'Echo the text back.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
          { name: 'ping', description: 'Answer pong.', inputSchema: { type: 'object', properties: {} } },
        ],
      });
    }
    if (message.method === 'tools/call') {
      const text = message.params?.name === 'ping' ? 'pong' : String(message.params?.arguments?.text ?? '');
      return reply({ content: [{ type: 'text', text }], isError: false });
    }
    return send(response, 200, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  base = `http://127.0.0.1:${port}`;
  return {
    url: `${base}/mcp`,
    base,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
