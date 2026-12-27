// A tiny language server for tests. It speaks LSP over stdio with Content-Length framing.
//   - initialize: answers with capabilities
//   - didOpen / didChange: publishes one error per line that contains BAD (after FAKE_DELAY_MS, default 5)
//   - definition / hover / documentSymbol / references: fixed answers
//   - rename, implementation, callHierarchy and workspace/symbol: answered from the open text, for the word "fake"
//   - FAKE_MODE=bare  announces none of the newer features (rename, implementations, callers, workspace symbols)
//   - FAKE_MODE=hang  never answers initialize
//   - FAKE_MODE=quiet publishes nothing for a clean file, and answers typescript.tsserverRequest, as typescript-language-server does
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
  if (mode === 'quiet' && !diagnostics.length) return;
  setTimeout(() => send({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics } }), delay);
}

function handle(message) {
  const { id, method, params } = message;
  logMethod(method);
  if (method === 'initialize') {
    if (mode === 'hang') return;
    const newer = mode === 'bare' ? {} : { renameProvider: true, implementationProvider: true, callHierarchyProvider: true, workspaceSymbolProvider: true };
    return send({ id, result: { capabilities: { textDocumentSync: 1, definitionProvider: true, hoverProvider: true, referencesProvider: true, documentSymbolProvider: true, ...(mode === 'quiet' ? { executeCommandProvider: { commands: ['typescript.tsserverRequest'] } } : {}), ...newer }, serverInfo: { name: 'fake' } } });
  }
  if (method === 'initialized') return;
  if (method === 'workspace/executeCommand') {
    const [command, { file }] = params.arguments;
    const text = [...docs].find(([uri]) => decodeURIComponent(uri).endsWith(file))?.[1] ?? '';
    const body = command === 'semanticDiagnosticsSync' ? text.split('\n').flatMap((line, index) => (line.includes('BAD') ? [{ start: { line: index + 1, offset: line.indexOf('BAD') + 1 }, text: 'BAD is not allowed', code: 1, category: 'error' }] : [])) : [];
    return send({ id, result: { type: 'response', success: true, body } });
  }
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
  // Every word "fake" in the open text is one place: the server's rename, call hierarchy and symbol answers all come from it.
  const fakeSites = (uri) => {
    const sites = [];
    (docs.get(uri) ?? '').split('\n').forEach((line, index) => {
      for (const match of line.matchAll(/(?<![\w$])fake(?![\w$])/g)) {
        sites.push({ start: { line: index, character: match.index }, end: { line: index, character: match.index + 4 } });
      }
    });
    return sites;
  };
  if (method === 'textDocument/rename') {
    const uri = params.textDocument.uri;
    return send({ id, result: { changes: { [uri]: fakeSites(uri).map((range) => ({ range, newText: params.newName })) } } });
  }
  if (method === 'textDocument/implementation') {
    return send({ id, result: [{ uri: params.textDocument.uri, range: { start: { line: 1, character: 0 }, end: { line: 1, character: 4 } } }] });
  }
  if (method === 'textDocument/prepareCallHierarchy') {
    const site = fakeSites(params.textDocument.uri)[0];
    return send({ id, result: site ? [{ name: 'fake', kind: 12, uri: params.textDocument.uri, range: site, selectionRange: site }] : [] });
  }
  if (method === 'callHierarchy/incomingCalls') {
    const site = { start: { line: 1, character: 0 }, end: { line: 1, character: 4 } };
    return send({ id, result: [{ from: { name: 'caller', kind: 12, uri: params.item.uri, range: site, selectionRange: site }, fromRanges: [site] }] });
  }
  if (method === 'workspace/symbol') {
    const found = [];
    for (const [uri, text] of docs) {
      if (text.includes(params.query)) found.push({ name: 'fake', kind: 12, location: { uri, range: fakeSites(uri)[0] ?? { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } });
    }
    return send({ id, result: found });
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
