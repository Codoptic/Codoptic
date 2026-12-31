// @vitest-environment node
/**
 * Live run: real free model, four ordinary requests. Runs only with DOCS_LIVE=1 (tools/docs-live.mjs sets it and passes
 * the FreeRouter settings). Writes each file and each page picture under DOCS_LIVE_OUT. Never prints a key.
 */
import { describe, expect, it } from 'vitest';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chatTurnWithToolsStream, resolveProviderApiKey, type ProviderSession } from '@/lib/agent/providers';
import { FREE_ROUTER_DEFAULT_BASE_URL } from '@/lib/agent/providers/freerouter';
import { NVIDIA_NIM_DEFAULT_BASE_URL } from '@/lib/agent/providers/nvidia';
import type { AssistantTurn, ChatMessage, ToolSpec } from '@/lib/agent/providers/types';
import type { TurnStream } from '@/lib/codesign/agent/loop';
import { runDocumentRequest, type DocTurn } from '../agentLoop';
import { drawPages } from '../pagePictures';

const LIVE = process.env.DOCS_LIVE === '1';
const OUT = process.env.DOCS_LIVE_OUT ?? path.join(os.tmpdir(), 'docs-live');
const MODEL = process.env.DOCS_LIVE_MODEL ?? 'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b';

/** 'nvidia' runs the same trial on NVIDIA's free models, for when FreeRouter is off. */
const PROVIDER = process.env.DOCS_LIVE_PROVIDER === 'nvidia' ? ('nvidia' as const) : ('freerouter' as const);

const REQUESTS: [string, string][] = [
  ['brief', 'Make me a one-page brief for the Ellery Street garden: 40 families are on the waiting list, the rain tank is funded, the grant closes 12 March. Word file, called Garden brief.'],
  ['report', 'Make a four-page Word report for the council on the garden project: why now, who is waiting, costs (raised beds $7,200, irrigation $3,400), and next steps. Call it Garden report.'],
  ['budget', 'Make an Excel budget called Garden budget: raised beds 12 at $600, one water tank at $2,400, seed at $1,500, with a total.'],
  ['letter', 'Write a letter to the Grants Team dated 4 January 2027 asking for the $10,000 garden grant. Sign it from Invented Person, Garden Lead. Call it Grant letter.'],
  ['deck', 'Make a six-slide deck for the council on the Ellery Street garden: 40 families on the waiting list, the rain tank is funded, the grant closes 12 March, the costs (raised beds $7,200, irrigation $3,400), and next steps. Call it Garden deck.'],
  ['flyer', 'Make a one-page flyer for the Ellery Street garden open day on Saturday 14 February 2027 at 9am, with a plot sign-up. Call it Garden flyer.'],
];

/** One model step over the free provider, through the same streaming path as the agent. Each step is written to `log`. */
function freeRouterTurn(session: ProviderSession, log: unknown[]): DocTurn {
  return async (messages: ChatMessage[], tools: ToolSpec[]): Promise<AssistantTurn> => {
    let final: AssistantTurn | undefined;
    for await (const event of chatTurnWithToolsStream(session, messages, tools, { toolChoice: 'auto' })) {
      if (event.type === 'final') final = event.turn;
    }
    if (!final) throw new Error('The model sent no final reply.');
    const lastResults = messages.filter((m) => m.role === 'tool').at(-1)?.toolResults ?? [];
    log.push({ resultsFromLastStep: lastResults.map((r) => ({ isError: r.isError, content: r.content })), reply: final.text.slice(0, 300), calls: final.toolCalls.map((c) => ({ name: c.name, input: JSON.stringify(c.input).slice(0, 20_000), invalid: c.invalidArguments ?? null })) });
    return final;
  };
}

/** The same session as a stream, for the claim check of each file: the run's own model, as in the agent. */
const streamOn = (session: ProviderSession): TurnStream => (messages, tools, signal) => chatTurnWithToolsStream(session, messages, tools, { signal });

describe.skipIf(!LIVE)('documents with a real free model', () => {
  it('makes six ordinary documents, and records time, calls and every page', async () => {
    const session: ProviderSession = {
      id: PROVIDER,
      model: MODEL,
      endpoint: PROVIDER === 'nvidia' ? NVIDIA_NIM_DEFAULT_BASE_URL : process.env.FREE_ROUTER_BASE_URL?.trim() || FREE_ROUTER_DEFAULT_BASE_URL,
      apiKey: resolveProviderApiKey(PROVIDER),
    };
    const results: Record<string, unknown>[] = [];
    for (const [name, request] of REQUESTS) {
      const folder = path.join(OUT, name);
      await mkdir(folder, { recursive: true });
      const started = Date.now();
      const log: unknown[] = [];
      const run = await runDocumentRequest(request, freeRouterTurn(session, log), folder, undefined, 10, streamOn(session));
      await writeFile(path.join(folder, 'transcript.json'), JSON.stringify(log, null, 2));
      const seconds = Math.round((Date.now() - started) / 1000);
      const pages: string[] = [];
      const file = run.files[0];
      if (file) {
        await copyFile(file.path, path.join(folder, file.name));
        const drawn = await drawPages(file.path, path.join(folder, 'pages'), 1);
        pages.push(...drawn.pictures);
      }
      results.push({ name, finished: run.finished, seconds, calls: run.calls, file: file?.name ?? null, pictures: pages.length, final: run.final.slice(0, 200) });
    }
    await writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    expect(results.every((r) => r.file !== null)).toBe(true);
  }, 3_600_000);
});
