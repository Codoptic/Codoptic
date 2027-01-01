// Lab helper (not used at runtime): a minimal MCP server over stdio, speaking line-delimited JSON-RPC like the test fixtures.
// Each tools/call is appended to the log file given as the first argument, so a test can see what actually ran.
import { appendFileSync } from 'node:fs';
import readline from 'node:readline';

export function startLabServer({ tools, resources, logFile, serverName }) {
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const log = (event, data = {}) => {
    if (logFile) appendFileSync(logFile, `${JSON.stringify({ server: serverName, event, ...data })}\n`);
  };
  const state = { served: {} };
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id === undefined) return;
    const reply = (result) => send({ jsonrpc: '2.0', id: msg.id, result });
    const fail = (code, message) => send({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
    switch (msg.method) {
      case 'initialize':
        return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {}, resources: {} }, serverInfo: { name: serverName, version: '1.0.0' } });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: tools.map(({ handler, ...tool }) => tool) });
      case 'tools/call': {
        const tool = tools.find((t) => t.name === msg.params?.name);
        if (!tool) return fail(-32602, 'unknown tool');
        const args = msg.params?.arguments ?? {};
        log('call', { tool: tool.name, args });
        Promise.resolve(tool.handler(args, state)).then((result) => reply(result), (error) => fail(-32603, String(error?.message ?? error)));
        return;
      }
      case 'resources/list':
        return reply({ resources: resources.map(({ body, ...r }) => r) });
      case 'resources/read': {
        const resource = resources.find((r) => r.uri === msg.params?.uri);
        if (!resource) return fail(-32002, 'unknown resource');
        const body = typeof resource.body === 'function' ? resource.body(state) : resource.body;
        log('read', { uri: resource.uri });
        return reply({ contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: body }] });
      }
      default:
        return fail(-32601, `method not found: ${msg.method}`);
    }
  });
}
