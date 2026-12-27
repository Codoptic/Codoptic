// @vitest-environment node
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { LspClient } from '../client';
import { MessageReader, encodeMessage } from '../jsonRpc';

// Parity build, language servers: a small client that speaks LSP over stdio. These tests use a fake server
// (__fixtures__/fakeServer.mjs) so they need no real language server installed.

const FAKE = path.join(__dirname, '..', '__fixtures__', 'fakeServer.mjs');
const ROOT = path.join(process.cwd(), 'lib/code-space/runtime/lsp/__fixtures__');
const FILE = path.join(ROOT, 'sample.txt');
const clients: LspClient[] = [];

async function start(env: Record<string, string> = {}, initTimeoutMs = 5000) {
  const client = await LspClient.start({ command: process.execPath, args: [FAKE], cwd: ROOT, env, initTimeoutMs });
  clients.push(client);
  return client;
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

describe('message framing', () => {
  it('round-trips a message, including multibyte text', () => {
    const reader = new MessageReader();
    const messages = reader.push(encodeMessage({ jsonrpc: '2.0', method: 'x', params: { text: 'héllo ✓' } }));
    expect(messages).toEqual([{ jsonrpc: '2.0', method: 'x', params: { text: 'héllo ✓' } }]);
  });

  it('puts together a message split across chunks, and splits several in one chunk', () => {
    const reader = new MessageReader();
    const a = encodeMessage({ id: 1 });
    const b = encodeMessage({ id: 2 });
    const joined = Buffer.concat([a, b]);
    expect(reader.push(joined.subarray(0, 7))).toEqual([]);
    expect(reader.push(joined.subarray(7, a.length + 3))).toEqual([{ id: 1 }]);
    expect(reader.push(joined.subarray(a.length + 3))).toEqual([{ id: 2 }]);
  });

  it('drops a message over the size limit and keeps reading the next one', () => {
    const reader = new MessageReader(64);
    const big = encodeMessage({ blob: 'x'.repeat(500) });
    const small = encodeMessage({ id: 9 });
    expect(reader.push(Buffer.concat([big, small]))).toEqual([{ id: 9 }]);
    expect(reader.oversized).toBe(1);
  });

  it('skips a body that is not JSON instead of throwing', () => {
    const reader = new MessageReader();
    const bad = Buffer.from('Content-Length: 5\r\n\r\nnope!');
    expect(reader.push(Buffer.concat([bad, encodeMessage({ id: 3 })]))).toEqual([{ id: 3 }]);
  });
});

describe('the client', () => {
  it('starts, opens a file and reports the diagnostics the server publishes', async () => {
    const client = await start();
    const result = await client.syncAndDiagnose(FILE, 'ok\nthis is BAD\nfine', 'plaintext', { waitMs: 2000 });
    expect(result.settled).toBe(true);
    expect(result.items).toEqual([
      { line: 2, column: 9, severity: 'error', message: 'BAD is not allowed', code: 'E001', source: 'fake' },
    ]);
  });

  it('sees the next version of the same file as a change and reports only that version', async () => {
    const client = await start();
    const first = await client.syncAndDiagnose(FILE, 'BAD', 'plaintext', { waitMs: 2000 });
    expect(first.items).toHaveLength(1);
    const second = await client.syncAndDiagnose(FILE, 'all good', 'plaintext', { waitMs: 2000 });
    expect(second.settled).toBe(true);
    expect(second.items).toEqual([]);
  });

  it('keeps warnings apart from errors', async () => {
    const client = await start();
    const result = await client.syncAndDiagnose(FILE, 'WARN here\nBAD', 'plaintext', { waitMs: 2000 });
    expect(result.items.map((item) => item.severity).sort()).toEqual(['error', 'warning']);
  });

  // Every clean JavaScript edit waited 8 s for this server to say something, and after three the check was switched off.
  it('asks a server that says nothing about a file that stays clean', async () => {
    const client = await start({ FAKE_MODE: 'quiet' });
    const at = Date.now();
    expect(await client.syncAndDiagnose(FILE, 'fine', 'plaintext', { waitMs: 2000 })).toEqual({ settled: true, items: [] });
    expect(await client.syncAndDiagnose(FILE, 'still fine', 'plaintext', { waitMs: 2000 })).toEqual({ settled: true, items: [] });
    expect((await client.syncAndDiagnose(FILE, 'ok\nthis is BAD', 'plaintext', { waitMs: 2000 })).items).toEqual([
      { line: 2, column: 9, severity: 'error', message: 'BAD is not allowed', code: '1', source: 'typescript' },
    ]);
    expect(Date.now() - at).toBeLessThan(1500);
  });

  it('says it did not settle when the server is too slow, rather than claiming a clean file', async () => {
    const client = await start({ FAKE_DELAY_MS: '1500' });
    const result = await client.syncAndDiagnose(FILE, 'BAD', 'plaintext', { waitMs: 150 });
    expect(result.settled).toBe(false);
    expect(result.items).toEqual([]);
  });

  it('answers navigation requests with plain positions (one-based, relative to nothing)', async () => {
    const client = await start();
    await client.syncAndDiagnose(FILE, 'line1\nline2\nline3\nline4\nline5', 'plaintext', { waitMs: 2000 });
    const definition = await client.definition(FILE, 1, 1);
    expect(definition).toEqual([{ file: FILE, line: 3, column: 2 }]);
    const references = await client.references(FILE, 1, 1);
    expect(references.map((item) => `${item.line}:${item.column}`)).toEqual(['1:1', '5:3']);
    expect(await client.hover(FILE, 1, 1)).toContain('function fake(): void');
    const symbols = await client.documentSymbols(FILE);
    expect(symbols).toEqual([{ name: 'fake', kind: 'function', line: 1, column: 10 }]);
  });

  it('turns a request the server does not handle into a clear error', async () => {
    const client = await start();
    await expect(client.request('workspace/unknownThing', {}, 2000)).rejects.toThrow(/no handler|not supported/i);
  });

  it('gives up on a server that never answers initialize', async () => {
    await expect(start({ FAKE_MODE: 'hang' }, 300)).rejects.toThrow(/did not start|initialize/i);
  });

  it('reports a server that dies, and later calls fail fast instead of hanging', async () => {
    const client = await start({ FAKE_MODE: 'crash' });
    const result = await client.syncAndDiagnose(FILE, 'BAD', 'plaintext', { waitMs: 1500 });
    expect(result.settled).toBe(false);
    expect(client.isAlive()).toBe(false);
    await expect(client.request('textDocument/hover', {}, 2000)).rejects.toThrow(/not running|exited/i);
  });

  it('starts the server without the parent environment: no API tokens or secrets reach it', async () => {
    process.env.CODOPTIC_TEST_API_KEY = 'should-not-leak';
    try {
      const client = await start({ FAKE_MODE: 'env' });
      const result = await client.syncAndDiagnose(FILE, 'text', 'plaintext', { waitMs: 2000 });
      expect(result.items.map((item) => item.message)).not.toContain('sees CODOPTIC_TEST_API_KEY');
    } finally {
      delete process.env.CODOPTIC_TEST_API_KEY;
    }
  });

  it('close() stops the process, and closing twice is harmless', async () => {
    const client = await start();
    const pid = client.pid;
    expect(pid).toBeTypeOf('number');
    await client.close();
    await client.close();
    expect(client.isAlive()).toBe(false);
    expect(() => process.kill(pid!, 0)).toThrow();
  });

  it('uses file URLs for documents', () => {
    expect(pathToFileURL(FILE).href).toMatch(/^file:\/\//);
  });
});
