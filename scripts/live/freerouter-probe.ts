/**
 * Live end-to-end probe of Codoptic's FreeRouter + NVIDIA NIM integration.
 *
 * Exercises Codoptic's own modules (provider registry, key pools, streaming parser,
 * fallback chain, services client, agent tools) against the real gateways.
 *
 *   npm run probe:live            # everything
 *   npm run probe:live -- chat    # only checks whose name contains "chat"
 *
 * Reads keys from .env.local. Prints a pass/fail table and exits non-zero on failure.
 */
import { promises as fs, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { makeProvider, chatWithRetry, chatTurnWithToolsStream, type ProviderSession } from '@/lib/agent/providers';
import { getKeyPool } from '@/lib/agent/providers/keyPool';
import { FallbackProvider, freeRouterToNimModel } from '@/lib/agent/providers/fallback';
import { FreeRouterProvider } from '@/lib/agent/providers/freerouter';
import { NvidiaProvider } from '@/lib/agent/providers/nvidia';
import * as fr from '@/lib/agent/freerouter/client';
import { executeFreeRouterTool, executeResearchWeb, type FreeRouterToolHost } from '@/lib/code-space/runtime/freeRouterTools';
import type { CodeAgentContext } from '@/lib/code-space/runtime/toolExecutor';

type Check = { name: string; run: () => Promise<string> };
const filter = process.argv.slice(2).find((a) => !a.startsWith('-'));

function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (w * 3 + 1) + 1 + x * 3);
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let x = 0xffffffff;
    for (const v of b) x = table[(x ^ v) & 0xff]! ^ (x >>> 8);
    return (x ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const probeRoots: string[] = [];
process.on('exit', () => {
  for (const root of probeRoots) rmSync(root, { recursive: true, force: true });
});

async function makeCtx(): Promise<CodeAgentContext> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codoptic-probe-'));
  probeRoots.push(root);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/session.ts'), 'export function refreshSessionToken(token: string) {\n  // rotate the JWT before it expires\n  return token + ".refreshed";\n}\n');
  await fs.writeFile(path.join(root, 'src/math.ts'), 'export const add = (a: number, b: number) => a + b;\n');
  await fs.writeFile(path.join(root, 'red.png'), png(256, 256, [220, 20, 20]));
  return {
    root,
    runId: 'probe',
    projectId: 'probe',
    sessionId: 'probe',
    autonomy: 'sandbox_autonomy',
    emit: () => undefined,
    emitRuntime: async () => undefined,
    artifacts: new Map(),
  } as unknown as CodeAgentContext;
}

const host: FreeRouterToolHost = { gate: async () => null, storeArtifact: async () => 'artifact-probe' };
const session: ProviderSession = { id: 'freerouter', model: 'fr-code', apiKey: '' };

const tool = {
  name: 'read_file',
  description: 'Read a file from the workspace.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
};

const checks: Check[] = [
  {
    name: 'pools: FreeRouter and NIM keys loaded',
    run: async () => {
      const f = getKeyPool('freerouter').size;
      const n = getKeyPool('nvidia').size;
      if (!f) throw new Error('no FreeRouter keys');
      return `freerouter=${f} keys, nvidia=${n} keys`;
    },
  },
  {
    name: 'chat: fr-fast via chatWithRetry',
    run: async () => {
      const text = await chatWithRetry({ ...session, model: 'fr-fast' }, [{ role: 'user', content: 'Reply with exactly: pong' }]);
      if (!/pong/i.test(text)) throw new Error(`unexpected: ${text.slice(0, 80)}`);
      return text.trim().slice(0, 40);
    },
  },
  {
    name: 'chat: strict JSON schema',
    run: async () => {
      const text = await chatWithRetry({ ...session, model: 'fr-fast' }, [{ role: 'user', content: 'Name one primary colour.' }], {
        jsonSchema: { type: 'object', properties: { colour: { type: 'string' } }, required: ['colour'], additionalProperties: false },
      });
      const parsed = JSON.parse(text) as { colour?: string };
      if (!parsed.colour) throw new Error(text);
      return JSON.stringify(parsed);
    },
  },
  {
    name: 'chat: streamed tool call (fr-code, agent loop path)',
    run: async () => {
      let reasoning = 0;
      let deltas = 0;
      let final;
      for await (const event of chatTurnWithToolsStream(session, [{ role: 'system', content: 'You are a coding agent. Use tools.' }, { role: 'user', content: 'Open src/app.ts with the read_file tool.' }], [tool])) {
        if (event.type === 'reasoning_delta') reasoning++;
        if (event.type === 'tool_call_delta') deltas++;
        if (event.type === 'final') final = event.turn;
      }
      const call = final?.toolCalls[0];
      if (call?.name !== 'read_file' || !String(call.input.path).includes('app.ts')) throw new Error(JSON.stringify(final).slice(0, 200));
      return `read_file(${JSON.stringify(call.input)}) after ${deltas} tool deltas, ${reasoning} reasoning deltas`;
    },
  },
  {
    name: 'chat: tool result continuation',
    run: async () => {
      let final;
      for await (const event of chatTurnWithToolsStream(
        { ...session, model: 'fr-code' },
        [
          { role: 'user', content: 'What does src/math.ts export? Use read_file, then answer in one sentence.' },
          { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'read_file', input: { path: 'src/math.ts' } }] },
          { role: 'tool', content: '', toolResults: [{ toolCallId: 'call_1', content: 'export const add = (a: number, b: number) => a + b;' }] },
        ],
        [tool],
      )) {
        if (event.type === 'final') final = event.turn;
      }
      if (!final?.text || !/add/i.test(final.text)) throw new Error(JSON.stringify(final).slice(0, 200));
      return final.text.slice(0, 100);
    },
  },
  {
    name: 'fallback: dead FreeRouter base URL → NVIDIA NIM',
    run: async () => {
      const notices: string[] = [];
      const chain = new FallbackProvider(
        { provider: new FreeRouterProvider({ apiKey: 'sk-fr-invalid-probe', endpoint: 'https://free-router-mauve.vercel.app/v1-does-not-exist' }), mapModel: (m) => m },
        { provider: new NvidiaProvider({ apiKey: '' }), mapModel: (m) => freeRouterToNimModel(m) },
        (info) => notices.push(`${info.from}->${info.to}`),
      );
      const text = await chain.chat({ model: 'fr-code', messages: [{ role: 'user', content: 'Reply with exactly: pong' }], maxTokens: 400 });
      if (!notices.length) throw new Error('fallback not used');
      return `${notices[0]}: ${text.trim().slice(0, 40)}`;
    },
  },
  {
    name: 'nim: direct streamed turn (key pool rotation)',
    run: async () => {
      const provider = makeProvider('nvidia', { apiKey: '' });
      let final;
      for await (const event of provider.chatWithToolsStream!({ model: 'nvidia/nemotron-3-ultra-550b-a55b', messages: [{ role: 'user', content: 'Reply with exactly: pong' }], tools: [] })) {
        if (event.type === 'final') final = event.turn;
      }
      if (!final?.text) throw new Error('empty');
      return final.text.trim().slice(0, 40);
    },
  },
  { name: 'service: web_search tool', run: async () => (await executeFreeRouterTool({ id: 't', name: 'web_search', input: { query: 'OpenCode agent tool loop', numResults: 3 } }, await makeCtx(), host)).content.slice(0, 160) },
  {
    name: 'service: fetch_url tool + SSRF guard',
    run: async () => {
      const ctx = await makeCtx();
      const blocked = await executeFreeRouterTool({ id: 't', name: 'fetch_url', input: { url: 'http://169.254.169.254/latest/meta-data' } }, ctx, host);
      if (!blocked.isError) throw new Error('metadata URL was not refused');
      const ok = await executeFreeRouterTool({ id: 't', name: 'fetch_url', input: { url: 'https://example.com' } }, ctx, host);
      if (ok.isError || !/Example Domain/.test(ok.content)) throw new Error(ok.content.slice(0, 200));
      return 'refused 169.254.169.254; read example.com';
    },
  },
  {
    name: 'service: research_web (queries + github)',
    run: async () => {
      const res = await executeResearchWeb({ id: 't', name: 'research_web', input: { queries: ['vitest mock fetch'], githubRepo: 'sst/opencode', maxChars: 2000 } }, await makeCtx(), host);
      if (res.isError || !/GitHub sst\/opencode/.test(res.content)) throw new Error(res.content.slice(0, 300));
      return `${res.content.length} chars`;
    },
  },
  {
    name: 'service: semantic_search tool (rerank or embeddings)',
    run: async () => {
      const started = Date.now();
      const res = await executeFreeRouterTool({ id: 't', name: 'semantic_search', input: { query: 'where is the session token refreshed?' } }, await makeCtx(), host);
      const method = /\((neural rerank|dense embeddings)/.exec(res.content)?.[1];
      if (!method || !/session\.ts/.test(res.content.split('###')[1] ?? '')) throw new Error(res.content.slice(0, 300));
      // A stalled reranker must cost its deadline, not minutes.
      if (Date.now() - started > 60_000) throw new Error(`took ${Math.round((Date.now() - started) / 1000)} s`);
      return `top hit src/session.ts via ${method}`;
    },
  },
  {
    name: 'service: analyze_image tool (vision)',
    run: async () => {
      const res = await executeFreeRouterTool({ id: 't', name: 'analyze_image', input: { path: 'red.png', prompt: 'What single colour fills this image? Answer with one word.' } }, await makeCtx(), host);
      if (res.isError || !/red/i.test(res.content)) throw new Error(res.content.slice(0, 200));
      return res.content.replace(/\s+/g, ' ').slice(0, 80);
    },
  },
  {
    name: 'service: ocr_document tool',
    run: async () => {
      const res = await executeFreeRouterTool({ id: 't', name: 'ocr_document', input: { path: 'red.png' } }, await makeCtx(), host);
      if (res.isError) throw new Error(res.content.slice(0, 200));
      return res.content.split('\n')[0]!;
    },
  },
  {
    name: 'service: generate_image tool',
    run: async () => {
      const ctx = await makeCtx();
      const res = await executeFreeRouterTool({ id: 't', name: 'generate_image', input: { prompt: 'a flat blue square icon', path: 'assets/icon.jpg' } }, ctx, host);
      if (res.isError) throw new Error(res.content);
      const stat = await fs.stat(path.join(ctx.root, 'assets/icon.jpg'));
      return `${stat.size} bytes JPEG`;
    },
  },
  {
    name: 'service: decide tool',
    run: async () => {
      const res = await executeFreeRouterTool({ id: 't', name: 'decide', input: { question: 'Does this command delete data?', evidence: 'Command: rm -rf ./build' } }, await makeCtx(), host);
      if (!/P\(yes\)/.test(res.content)) throw new Error(res.content);
      return res.content;
    },
  },
  {
    name: 'service: embeddings',
    run: async () => {
      const vectors = await fr.embed({ input: ['agent loop', 'tool call'], dimensions: 256 });
      if (vectors.length !== 2 || vectors[0]!.length !== 256) throw new Error(`shape ${vectors.length}x${vectors[0]?.length}`);
      return '2 x 256';
    },
  },
  {
    name: 'service: translate',
    run: async () => (await fr.translate({ input: ['good morning'], source: 'en', target: 'fr' }))[0] ?? '',
  },
  {
    name: 'service: deep_research (quick)',
    run: async () => {
      const res = await fr.deepResearch({ query: 'How does Aider build its repository map?', depth: 'quick' });
      if (!res.report || !res.sources.length) throw new Error(JSON.stringify(res).slice(0, 200));
      return `${res.report.length} chars, ${res.sources.length} sources`;
    },
  },
];

async function main(): Promise<void> {
  const selected = filter ? checks.filter((c) => c.name.includes(filter)) : checks;
  const rows: Array<{ name: string; ok: boolean; ms: number; detail: string }> = [];
  // Run sequentially in small groups: the FreeRouter key cap rejects large bursts.
  for (const check of selected) {
    const started = Date.now();
    try {
      const detail = await check.run();
      rows.push({ name: check.name, ok: true, ms: Date.now() - started, detail });
    } catch (err) {
      rows.push({ name: check.name, ok: false, ms: Date.now() - started, detail: err instanceof Error ? err.message : String(err) });
    }
    const row = rows.at(-1)!;
    console.log(`${row.ok ? 'PASS' : 'FAIL'}  ${String(row.ms).padStart(6)}ms  ${row.name}\n        ${row.detail.replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  const failed = rows.filter((r) => !r.ok).length;
  console.log(`\n${rows.length - failed}/${rows.length} passed`);
  for (const snap of [getKeyPool('freerouter'), getKeyPool('nvidia')]) {
    console.log(`${snap.id}: ${snap.snapshot().map((s) => `#${s.slot}:${s.state}`).join(' ')}`);
  }
  process.exit(failed ? 1 : 0);
}

void main();
