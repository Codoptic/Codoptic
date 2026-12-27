#!/usr/bin/env node
// Test fixture: an MCP server that speaks the 2026-07-28 revision over stdio (server/discover, no initialize).
// Not used at runtime. It answers only what the protocol tests need: discovery, one echo tool, empty lists.
import readline from 'node:readline';

const MODERN = '2026-07-28';
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined || !message.method) return;
  const reply = (result) => send({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...result } });
  switch (message.method) {
    case 'server/discover':
      return reply({
        supportedVersions: [MODERN, '2025-11-25'],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'modern-fixture', version: '1.0.0' },
      });
    case 'tools/list':
      return reply({ tools: [{ name: 'echo', description: 'Echo the text back.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] });
    case 'tools/call':
      // This revision has no server-to-client request: a question comes back as the result, and the call is made again with the answer.
      if (message.params?.arguments?.text === 'ask me') {
        const answer = message.params?.inputResponses?.colour;
        if (!answer) {
          return reply({
            resultType: 'input_required',
            inputRequests: { colour: { method: 'elicitation/create', params: { mode: 'form', message: 'Which colour?', requestedSchema: { type: 'object', properties: { colour: { type: 'string' } }, required: ['colour'] } } } },
            requestState: 'state-1',
          });
        }
        return reply({ content: [{ type: 'text', text: `${answer.action}:${answer.content?.colour ?? 'none'}:${message.params?.requestState}` }] });
      }
      return reply({ content: [{ type: 'text', text: `modern:${message.params?.arguments?.text ?? ''}` }] });
    case 'ping':
      return reply({});
    default:
      return send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `method not found: ${message.method}` } });
  }
});
