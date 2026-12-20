// A tiny language server for tests. It speaks LSP over stdio with Content-Length framing.
//   - initialize: answers with capabilities
//   - didOpen / didChange: publishes one error per line that contains BAD (after FAKE_DELAY_MS, default 5)
//   - definition / hover / documentSymbol / references: fixed answers
//   - FAKE_MODE=hang  never answers initialize
//   - FAKE_MODE=crash exits when the first document opens
//   - FAKE_MODE=env   publishes the names of API-ish environment variables it can see, as diagnostics
import { appendFileSync } from 'node:fs';
// FAKE_SPAWN_LOG=<file> appends a line each time the server starts, so a test can count restarts.
if (process.env.FAKE_SPAWN_LOG) appendFileSync(process.env.FAKE_SPAWN_LOG, 'started\n');
// FAKE_METHOD_LOG=<file> appends every method the client sends, so a test can count didOpen and didClose.
const logMethod = (method) => { if (process.env.FAKE_METHOD_LOG && method) appendFileSync(process.env.FAKE_METHOD_LOG, `${method}\n`); };
// FAKE_MODE=stubborn ignores SIGTERM, as a real server stuck in a long analysis can.
if (process.env.FAKE_MODE === 'stubborn') process.on('SIGTERM', () => {});
let buffer = Buffer.alloc(0);
const argDelay = process.argv.find((arg) => arg.startsWith('--delay='));
const delay = Number(argDelay ? argDelay.slice(8) : process.env.FAKE_DELAY_MS ?? 5);
const mode = process.env.FAKE_MODE ?? '';
const docs = new Map();

function send(message) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }), 'utf8');
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

function publish(uri) {
  const text = docs.get(uri) ?? '';
  const diagnostics = [];
  text.split('\n').forEach((line, index) => {
    if (line.includes('BAD')) {
      diagnostics.push({ range: { start: { line: index, character: line.indexOf('BAD') }, end: { line: index, character: line.indexOf('BAD') + 3 } }, severity: 1, message: 'BAD is not allowed', code: 'E001', source: 'fake' });
    }
    if (line.includes('WARN')) {
      diagnostics.push({ range: { start: { line: index, character: 0 }, end: { line: index, character: 4 } }, severity: 2, message: 'WARN noted', source: 'fake' });
    }
  });
  if (mode === 'env') {
    for (const name of Object.keys(process.env)) {
      if (/TOKEN|SECRET|API_KEY/i.test(name)) diagnostics.push({ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity: 1, message: `sees ${name}` });
      if (/^(GOTOOLCHAIN|GOFLAGS|CGO_ENABLED|RUSTC_WRAPPER|CARGO_NET_OFFLINE)$/.test(name)) diagnostics.push({ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity: 1, message: `has ${name}=${process.env[name]}` });
    }
  }
  setTimeout(() => send({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics } }), delay);
}

function handle(message) {
  const { id, method, params } = message;
  logMethod(method);
  if (method === 'initialize') {
    if (mode === 'hang') return;
    return send({ id, result: { capabilities: { textDocumentSync: 1, definitionProvider: true, hoverProvider: true, referencesProvider: true, documentSymbolProvider: true }, serverInfo: { name: 'fake' } } });
  }
  if (method === 'initialized') return;
  if (method === 'shutdown') return send({ id, result: null });
  if (method === 'exit') process.exit(0);
  if (method === 'textDocument/didOpen') {
    if (mode === 'crash') process.exit(3);
    docs.set(params.textDocument.uri, params.textDocument.text);
    return publish(params.textDocument.uri);
  }
  if (method === 'textDocument/didChange') {
    docs.set(params.textDocument.uri, params.contentChanges[params.contentChanges.length - 1].text);
    return publish(params.textDocument.uri);
  }
  if (method === 'textDocument/didClose') return docs.delete(params.textDocument.uri);
  if (method === 'textDocument/definition') {
    return send({ id, result: [{ uri: params.textDocument.uri, range: { start: { line: 2, character: 1 }, end: { line: 2, character: 5 } } }] });
  }
  if (method === 'textDocument/references') {
    return send({ id, result: [{ uri: params.textDocument.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } }, { uri: params.textDocument.uri, range: { start: { line: 4, character: 2 }, end: { line: 4, character: 5 } } }] });
  }
  if (method === 'textDocument/hover') return send({ id, result: { contents: { kind: 'markdown', value: '```ts\nfunction fake(): void\n```' } } });
  if (method === 'textDocument/documentSymbol') {
    return send({ id, result: [{ name: 'fake', kind: 12, range: { start: { line: 0, character: 0 }, end: { line: 3, character: 1 } }, selectionRange: { start: { line: 0, character: 9 }, end: { line: 0, character: 13 } }, children: [] }] });
  }
  if (id !== undefined) send({ id, error: { code: -32601, message: `no handler for ${method}` } });
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf('\r\n\r\n');
    if (headerEnd < 0) return;
    const match = /Content-Length: (\d+)/i.exec(buffer.subarray(0, headerEnd).toString('ascii'));
    if (!match) return;
    const length = Number(match[1]);
    if (buffer.length < headerEnd + 4 + length) return;
    const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString('utf8');
    buffer = buffer.subarray(headerEnd + 4 + length);
    handle(JSON.parse(body));
  }
});
