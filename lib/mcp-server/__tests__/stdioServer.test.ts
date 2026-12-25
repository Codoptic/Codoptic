// @vitest-environment node
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The real `codoptic mcp` process over its stdio transport: spawned, initialised, its tools listed, and a run started
// through a fake loopback Codoptic. Nothing but protocol may be written to its stdout, or the client rejects it.

const REPO = path.resolve(import.meta.dirname, '../../..');
const TOKEN = 'stdio-token-do-not-print';
const RUN = 'run:1700000000001:def456';

let root: string;
let fake: http.Server;
let base: string;
let received: Array<{ method: string; url: string; auth: string | undefined; body: string }> = [];

function spawnSpec(url: string) {
  const tsx = createRequire(path.join(REPO, 'package.json')).resolve('tsx');
  return {
    command: process.execPath,
    args: ['--import', tsx, path.join(REPO, 'scripts', 'codoptic.ts'), 'mcp', '--root', root],
    cwd: REPO,
    env: { ...process.env, CODOPTIC_URL: url, CODOPTIC_API_TOKEN: TOKEN, TSX_TSCONFIG_PATH: path.join(REPO, 'tsconfig.json') } as Record<string, string>,
    stderr: 'pipe' as const,
  };
}

async function open(url: string): Promise<Client> {
  const client = new Client({ name: 'stdio-test', version: '1' });
  await client.connect(new StdioClientTransport(spawnSpec(url)));
  return client;
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'mcp-stdio-'));
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    req.on('end', () => {
      received.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body });
      const reply = req.url === '/api/code-space/runs/start' ? { status: 201, json: { runId: RUN } } : { status: 404, json: { error: 'no route' } };
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.json));
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', () => resolve()));
  base = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
}, 30_000);

afterAll(async () => {
  await new Promise<void>((resolve) => fake.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
});

describe('codoptic mcp over stdio', () => {
  it('initialises, lists the diagram and run tools, and starts a run through the local server', async () => {
    received = [];
    const client = await open(base);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['check_diagram', 'write_diagram', 'start_run', 'get_run', 'wait_run', 'send_instruction', 'stop_run']));
      expect(tools.map((tool) => tool.name)).not.toContain('approve_tool_call');
      const result = await client.callTool({ name: 'start_run', arguments: { prompt: 'Add a test', mode: 'code' } });
      expect(result.isError).not.toBe(true);
      expect((result.content as Array<{ text: string }>)[0]!.text).toContain(RUN);
    } finally {
      await client.close();
    }
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ method: 'POST', url: '/api/code-space/runs/start', auth: `Bearer ${TOKEN}` });
    expect(JSON.parse(received[0]!.body)).toEqual({ projectRoot: root, prompt: 'Add a test', mode: 'code' });
  }, 60_000);

  it('answers with a fix when Codoptic is not running, and never shows the token', async () => {
    const closed = await new Promise<number>((resolve) => {
      const probe = http.createServer();
      probe.listen(0, '127.0.0.1', () => {
        const port = (probe.address() as { port: number }).port;
        probe.close(() => resolve(port));
      });
    });
    const client = await open(`http://127.0.0.1:${closed}`);
    try {
      const result = await client.callTool({ name: 'get_run', arguments: { runId: RUN } });
      const text = (result.content as Array<{ text: string }>)[0]!.text;
      expect(result.isError).toBe(true);
      expect(text).toContain('Codoptic is not running');
      expect(text).not.toContain(TOKEN);
    } finally {
      await client.close();
    }
  }, 60_000);
});
