// @vitest-environment node
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OllamaProvider } from '../ollama';
import { resetToolRefusals } from '../local';
import { resetPreparedModels } from '@/lib/local-models/prepare';
import { resetProbeCache } from '@/lib/local-models/probe';
import type { AssistantTurn, ChatMessage, ChatWithToolsParams, ChatWithToolsStreamEvent, ToolSpec } from '../types';

const ROOT = 'http://localhost:11434';
const BASE = `${ROOT}/v1`;
const MODEL = 'qwen3:4b';

const READ_FILE: ToolSpec = {
  name: 'read_file',
  description: 'Read a file',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
};

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/** Newline-delimited JSON, as /api/chat streams it. */
const ndjson = (lines: unknown[]) =>
  new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  });

interface FakeOllamaOptions {
  /** The answer to POST /api/chat. Receives the parsed request body. */
  chat: (body: any) => Response | Promise<Response>;
  /** The context length the model was trained for, as /api/show reports it. */
  contextLength?: number;
  /** The capabilities /api/show reports. Default: completion and tools. */
  capabilities?: string[];
}

/** A fake Ollama server behind global fetch: /api/version, /api/show and /api/chat. */
function fakeOllama(opts: FakeOllamaOptions) {
  const seen: Array<{ path: string; method: string; body: any }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      seen.push({ path, method: init?.method ?? 'GET', body });
      if (path === '/api/version') return json({ version: '0.40.0' });
      if (path === '/api/tags') return json({ models: [] });
      if (path === '/api/show') {
        return json({
          capabilities: opts.capabilities ?? ['completion', 'tools'],
          model_info: { 'qwen3.context_length': opts.contextLength ?? 40_960 },
        });
      }
      if (path === '/api/chat') return opts.chat(body);
      return json({ error: 'not found' }, 404);
    }),
  );
  return {
    seen,
    chats: () => seen.filter((request) => request.path === '/api/chat'),
  };
}

async function collect(provider: OllamaProvider, params: ChatWithToolsParams): Promise<ChatWithToolsStreamEvent[]> {
  const events: ChatWithToolsStreamEvent[] = [];
  for await (const event of provider.chatWithToolsStream(params)) events.push(event);
  return events;
}

function finalTurn(events: ChatWithToolsStreamEvent[]): AssistantTurn {
  const last = events.at(-1);
  if (last?.type !== 'final') throw new Error(`expected a final event, got ${last?.type}`);
  return last.turn;
}

const USER: ChatMessage[] = [{ role: 'user', content: 'Read a.ts' }];
const params = (over: Partial<ChatWithToolsParams> = {}): ChatWithToolsParams => ({
  model: MODEL,
  messages: USER,
  tools: [],
  ...over,
});
const providerWith = (over: Partial<{ contextWindow: number; temperature: number; maxTokens: number; thinking: boolean }> = {}) =>
  new OllamaProvider({ apiKey: '', endpoint: BASE, ...over });

const DONE_STOP = { done: true, done_reason: 'stop', prompt_eval_count: 20, eval_count: 12 };

beforeEach(() => {
  resetProbeCache();
  resetPreparedModels();
  resetToolRefusals();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetProbeCache();
  resetPreparedModels();
  resetToolRefusals();
});

describe('Ollama request body', () => {
  it('asks for the context window, keeps the prompt whole and keeps the model loaded', async () => {
    const server = fakeOllama({ chat: () => ndjson([{ message: { content: 'ok' }, done: false }, DONE_STOP]) });
    await collect(providerWith(), params());

    const request = server.chats()[0]!;
    expect(request.body.stream).toBe(true);
    expect(request.body.truncate).toBe(false);
    expect(request.body.shift).toBe(false);
    expect(request.body.keep_alive).toBe('30m');
    expect(request.body.options.num_ctx).toBeGreaterThan(0);
  });

  it('sizes num_ctx from the machine when the person sets no window, capped by the model', async () => {
    vi.spyOn(os, 'totalmem').mockReturnValue(64 * 1024 ** 3);
    const server = fakeOllama({ contextLength: 262_144, chat: () => ndjson([{ message: { content: 'ok' }, done: false }, DONE_STOP]) });
    await collect(providerWith(), params());

    // 64 GiB asks for 65,536; the model's 262,144 does not raise it.
    expect(server.chats()[0]!.body.options.num_ctx).toBe(65_536);
  });

  it('uses the context window the person set over what the server or the machine would pick', async () => {
    vi.spyOn(os, 'totalmem').mockReturnValue(64 * 1024 ** 3);
    const server = fakeOllama({ contextLength: 262_144, chat: () => ndjson([{ message: { content: 'ok' }, done: false }, DONE_STOP]) });
    await collect(providerWith({ contextWindow: 8_192 }), params());

    const { options } = server.chats()[0]!.body;
    expect(options.num_ctx).toBe(8_192);
    // The reply budget stays under half the window, so the prompt keeps room.
    expect(options.num_predict).toBeLessThanOrEqual(4_096);
  });

  it('sends the temperature only when one is set', async () => {
    const server = fakeOllama({ chat: () => ndjson([{ message: { content: 'ok' }, done: false }, DONE_STOP]) });
    await collect(providerWith({ temperature: 0.3 }), params());
    await collect(providerWith(), params());

    const withTemp = server.chats()[0]!;
    const withoutTemp = server.chats()[1]!;
    expect(withTemp.body.options.temperature).toBe(0.3);
    expect(withoutTemp.body.options).not.toHaveProperty('temperature');
  });

  it('sends the tool specs and returns tool calls whose arguments are already an object', async () => {
    fakeOllama({
      chat: () =>
        ndjson([
          { message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.ts' } } }] }, done: false },
          DONE_STOP,
        ]),
    });
    const events = await collect(providerWith(), params({ tools: [READ_FILE] }));
    const turn = finalTurn(events);

    expect(turn.toolCalls).toEqual([{ id: 'call_0', name: 'read_file', input: { path: 'a.ts' } }]);
    expect(turn.stopReason).toBe('tool_use');
    expect(turn.usage).toEqual({ promptTokens: 20, completionTokens: 12, totalTokens: 32 });
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool_call_delta', toolCallId: 'call_0', name: 'read_file' }));
  });

  it('names the tool in each tool result message, so the model knows which call it answers', async () => {
    const server = fakeOllama({ chat: () => ndjson([{ message: { content: 'done' }, done: false }, DONE_STOP]) });
    const messages: ChatMessage[] = [
      { role: 'user', content: 'Read a.ts' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_a', name: 'read_file', input: { path: 'a.ts' } }],
      },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'call_a', content: 'export const x = 1' }] },
    ];
    await collect(providerWith(), params({ messages, tools: [READ_FILE] }));

    const sent = server.chats()[0]!.body.messages;
    expect(sent[1]).toMatchObject({ role: 'assistant', tool_calls: [{ id: 'call_a', function: { name: 'read_file', arguments: { path: 'a.ts' } } }] });
    expect(sent[2]).toEqual({ role: 'tool', tool_name: 'read_file', tool_call_id: 'call_a', content: 'export const x = 1' });
  });

  it('turns thinking off when asked, for a model that has thinking', async () => {
    const server = fakeOllama({
      capabilities: ['completion', 'tools', 'thinking'],
      chat: () => ndjson([{ message: { content: 'ok' }, done: false }, DONE_STOP]),
    });
    await collect(providerWith({ thinking: false }), params());
    expect(server.chats()[0]!.body.think).toBe(false);
  });

  it('does not send the thinking switch to a model without thinking', async () => {
    const server = fakeOllama({
      chat: () => ndjson([{ message: { content: 'ok' }, done: false }, DONE_STOP]),
    });
    await collect(providerWith({ thinking: false }), params());
    expect(server.chats()[0]!.body).not.toHaveProperty('think');
  });
});

describe('Ollama stream outcome', () => {
  it('ends as max_tokens when the server stops at the output limit', async () => {
    fakeOllama({
      chat: () => ndjson([{ message: { content: 'partial' }, done: false }, { done: true, done_reason: 'length', prompt_eval_count: 5, eval_count: 8192 }]),
    });
    const turn = finalTurn(await collect(providerWith(), params()));

    expect(turn.stopReason).toBe('max_tokens');
    expect(turn.text).toBe('partial');
    expect(turn.usage?.completionTokens).toBe(8192);
  });

  it('ends as max_tokens when the stream stops without its closing line, and discards its tool calls', async () => {
    fakeOllama({
      chat: () =>
        ndjson([
          { message: { content: 'hel' }, done: false },
          { message: { tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.ts' } } }] }, done: false },
        ]),
    });
    const turn = finalTurn(await collect(providerWith(), params({ tools: [READ_FILE] })));

    expect(turn.stopReason).toBe('max_tokens');
    expect(turn.text).toBe('hel');
  });

  it('throws the error line the server sends mid-stream', async () => {
    fakeOllama({
      chat: () => ndjson([{ message: { content: 'x' }, done: false }, { error: 'model runner has stopped' }]),
    });

    await expect(collect(providerWith(), params())).rejects.toThrow('Ollama: model runner has stopped');
  });

  it('says how to start Ollama when it cannot be reached', async () => {
    fakeOllama({
      chat: () => {
        throw new TypeError('fetch failed');
      },
    });

    await expect(collect(providerWith(), params())).rejects.toThrow(
      'Cannot reach Ollama at http://localhost:11434. Start it with: ollama serve',
    );
  });
});
