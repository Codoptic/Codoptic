// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnthropicProvider, CACHE_REJECTION_MS, resetPromptCachingRejections } from '../anthropic';
import type { AssistantTurn, ChatWithToolsParams, ChatWithToolsStreamEvent } from '../types';

interface Seen {
  body?: Record<string, unknown>;
}

const EMPTY_RESPONSE = { content: [], stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0 } };

/** Builds a provider whose SDK client is replaced by a fake; records the request body it receives. */
function providerWith(seen: Seen, response: unknown = EMPTY_RESPONSE, events: unknown[] = []): AnthropicProvider {
  const provider = new AnthropicProvider({ apiKey: 'test-key' });
  (provider as unknown as { client: unknown }).client = {
    messages: {
      create: async (body: Record<string, unknown>) => {
        seen.body = body;
        return response;
      },
      stream: (body: Record<string, unknown>) => {
        seen.body = body;
        return (async function* () {
          for (const event of events) yield event;
        })();
      },
    },
  };
  return provider;
}

const baseParams: ChatWithToolsParams = { model: 'claude-test', messages: [{ role: 'user', content: 'hi' }], tools: [] };

async function collect(provider: AnthropicProvider, params: ChatWithToolsParams = baseParams): Promise<ChatWithToolsStreamEvent[]> {
  const events: ChatWithToolsStreamEvent[] = [];
  for await (const event of provider.chatWithToolsStream(params)) events.push(event);
  return events;
}

function finalTurnOf(events: ChatWithToolsStreamEvent[]): AssistantTurn {
  const finals = events.filter((e): e is Extract<ChatWithToolsStreamEvent, { type: 'final' }> => e.type === 'final');
  expect(finals).toHaveLength(1);
  const last = events[events.length - 1];
  expect(last).toBe(finals[0]);
  if (!finals[0]) throw new Error('no final turn');
  return finals[0].turn;
}

describe('AnthropicProvider.chatWithTools request shape', () => {
  it('moves system text out of messages and maps tool turns to tool_use and tool_result blocks', async () => {
    const seen: Seen = {};
    const provider = providerWith(seen);
    await provider.chatWithTools({
      model: 'claude-test',
      messages: [
        { role: 'system', content: 'sys A' },
        { role: 'system', content: 'sys B' },
        { role: 'user', content: 'fix it' },
        { role: 'assistant', content: 'looking', toolCalls: [{ id: 't1', name: 'read_file', input: { path: 'a.ts' } }] },
        {
          role: 'tool',
          content: '',
          toolResults: [
            { toolCallId: 't1', content: 'file body' },
            { toolCallId: 't2', content: 'boom', isError: true },
          ],
        },
      ],
      tools: [],
    });

    expect(seen.body?.system).toEqual([{ type: 'text', text: 'sys A\n\nsys B', cache_control: { type: 'ephemeral' } }]);
    expect(seen.body?.messages).toEqual([
      { role: 'user', content: 'fix it' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'looking' },
          { type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'a.ts' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: 'file body' },
          { type: 'tool_result', tool_use_id: 't2', content: 'boom', is_error: true, cache_control: { type: 'ephemeral' } },
        ],
      },
    ]);
  });

  it('omits the text block for an assistant tool turn with no text', async () => {
    const seen: Seen = {};
    const provider = providerWith(seen);
    await provider.chatWithTools({
      model: 'claude-test',
      messages: [
        { role: 'user', content: 'go' },
        { role: 'assistant', content: '', toolCalls: [{ id: 't9', name: 'list_dir', input: {} }] },
      ],
      tools: [],
    });

    expect(seen.body?.messages).toEqual([
      { role: 'user', content: 'go' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't9', name: 'list_dir', input: {}, cache_control: { type: 'ephemeral' } }] },
    ]);
    expect(seen.body).not.toHaveProperty('system');
  });

  it('sends tools as name, description and input_schema with tool_choice auto by default', async () => {
    const seen: Seen = {};
    const provider = providerWith(seen);
    const schema = { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] };
    await provider.chatWithTools({
      ...baseParams,
      tools: [{ name: 'read_file', description: 'Read a file', inputSchema: schema }],
    });

    expect(seen.body?.tools).toEqual([{ name: 'read_file', description: 'Read a file', input_schema: schema, cache_control: { type: 'ephemeral' } }]);
    expect(seen.body?.tool_choice).toEqual({ type: 'auto' });
  });

  it('maps toolChoice required to any and none to none', async () => {
    const tool = { name: 'read_file', description: 'Read', inputSchema: { type: 'object' } };

    const requiredSeen: Seen = {};
    await providerWith(requiredSeen).chatWithTools({ ...baseParams, tools: [tool], toolChoice: 'required' });
    expect(requiredSeen.body?.tool_choice).toEqual({ type: 'any' });

    const noneSeen: Seen = {};
    await providerWith(noneSeen).chatWithTools({ ...baseParams, tools: [tool], toolChoice: 'none' });
    expect(noneSeen.body?.tool_choice).toEqual({ type: 'none' });
  });

  it('sends no tools or tool_choice when the tool list is empty', async () => {
    const seen: Seen = {};
    await providerWith(seen).chatWithTools({ ...baseParams, tools: [], toolChoice: 'required' });

    expect(seen.body).not.toHaveProperty('tools');
    expect(seen.body).not.toHaveProperty('tool_choice');
  });

  it('uses the requested max_tokens when one is given', async () => {
    const seen: Seen = {};
    await providerWith(seen).chatWithTools({ ...baseParams, maxTokens: 123 });

    expect(seen.body?.max_tokens).toBe(123);
  });
});

describe('AnthropicProvider.chatWithTools response parsing', () => {
  it('joins text blocks, maps tool_use blocks to toolCalls and reports usage', async () => {
    const provider = providerWith(
      {},
      {
        content: [
          { type: 'text', text: 'Hello ' },
          { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } },
          { type: 'text', text: 'world' },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    );
    const turn = await provider.chatWithTools(baseParams);

    expect(turn).toEqual({
      text: 'Hello world',
      toolCalls: [{ id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } }],
      stopReason: 'tool_use',
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });
  });

  it.each([
    ['end_turn', 'end_turn'],
    ['stop_sequence', 'end_turn'],
    ['max_tokens', 'max_tokens'],
    ['refusal', 'refusal'],
  ])('maps stop_reason %s to %s', async (apiReason, expected) => {
    const provider = providerWith({}, { content: [{ type: 'text', text: 'x' }], stop_reason: apiReason, usage: { input_tokens: 1, output_tokens: 1 } });
    const turn = await provider.chatWithTools(baseParams);

    expect(turn.stopReason).toBe(expected);
  });

  it('downgrades tool_use stop_reason to end_turn when no tool_use block came back', async () => {
    const provider = providerWith({}, { content: [{ type: 'text', text: 'done' }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
    const turn = await provider.chatWithTools(baseParams);

    expect(turn.stopReason).toBe('end_turn');
    expect(turn.toolCalls).toEqual([]);
  });

  it('counts cache read and creation tokens in promptTokens, as the streaming path does', async () => {
    // Currently fails: non-streaming reports promptTokens 10 (cache tokens dropped), while streaming reports 105.
    const provider = providerWith(
      {},
      {
        content: [{ type: 'text', text: 'x' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 90, cache_creation_input_tokens: 5 },
      },
    );
    const turn = await provider.chatWithTools(baseParams);

    expect(turn.usage?.promptTokens).toBe(105);
  });
});

describe('AnthropicProvider.chatWithToolsStream', () => {
  it('yields text_delta events and a single final turn with usage', async () => {
    const provider = providerWith(
      {},
      undefined,
      [
        { type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } },
        { type: 'message_stop' },
      ],
    );
    const events = await collect(provider);

    expect(events.filter((e) => e.type === 'text_delta')).toEqual([
      { type: 'text_delta', delta: 'Hel' },
      { type: 'text_delta', delta: 'lo' },
    ]);
    expect(finalTurnOf(events)).toEqual({
      text: 'Hello',
      toolCalls: [],
      stopReason: 'end_turn',
      usage: { promptTokens: 100, completionTokens: 7, totalTokens: 107 },
    });
  });

  it('accumulates input_json_delta fragments into one parsed tool call', async () => {
    const provider = providerWith(
      {},
      undefined,
      [
        { type: 'message_start', message: { usage: { input_tokens: 50, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Let me check.' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'edit_file', input: {} } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'src/a.ts", "x"' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: ':1}' } },
        { type: 'content_block_stop', index: 1 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 20 } },
      ],
    );
    const events = await collect(provider);

    expect(events).toContainEqual({ type: 'tool_call_delta', toolCallId: 'toolu_1', name: 'edit_file' });
    expect(events.filter((e) => e.type === 'tool_call_delta' && e.inputDelta !== undefined)).toHaveLength(3);
    expect(finalTurnOf(events)).toEqual({
      text: 'Let me check.',
      toolCalls: [{ id: 'toolu_1', name: 'edit_file', input: { path: 'src/a.ts', x: 1 } }],
      stopReason: 'tool_use',
      usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 },
    });
  });

  it('orders tool calls by content block index, not arrival order', async () => {
    const provider = providerWith(
      {},
      undefined,
      [
        { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'second', name: 'b', input: {} } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'first', name: 'a', input: {} } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
        { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"n":2}' } },
        { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } },
      ],
    );
    const turn = finalTurnOf(await collect(provider));

    expect(turn.toolCalls.map((c) => c.id)).toEqual(['first', 'second']);
    expect(turn.toolCalls[1]?.input).toEqual({ n: 2 });
  });

  it('adds cache read and creation tokens into promptTokens', async () => {
    const provider = providerWith(
      {},
      undefined,
      [
        {
          type: 'message_start',
          message: { usage: { input_tokens: 10, output_tokens: 0, cache_read_input_tokens: 200, cache_creation_input_tokens: 40 } },
        },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } },
      ],
    );
    const turn = finalTurnOf(await collect(provider));

    // The cache read is also reported on its own, so the usage record can show how much came from the cache.
    expect(turn.usage).toEqual({ promptTokens: 250, completionTokens: 3, totalTokens: 253, cachedTokens: 200 });
  });

  it('keeps a tool call cut off at max_tokens as max_tokens, so it is not runnable', async () => {
    const provider = providerWith(
      {},
      undefined,
      [
        { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_x', name: 'edit_file', input: {} } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"edits":[{"path":"a' } },
        { type: 'message_delta', delta: { stop_reason: 'max_tokens', stop_sequence: null }, usage: { output_tokens: 8192 } },
      ],
    );
    const turn = finalTurnOf(await collect(provider));

    expect(turn.stopReason).toBe('max_tokens');
    expect(turn.toolCalls).toHaveLength(1);
  });

  it('does not report a tool call with unparseable JSON as runnable when the stop_reason is tool_use', async () => {
    // Currently fails: parseAnthropicToolInput (anthropic.ts catch block) turns the bad JSON into {},
    // and stopReason is promoted to 'tool_use', so the loop would execute edit_file with empty input.
    const provider = providerWith(
      {},
      undefined,
      [
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_y', name: 'edit_file', input: {} } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"edits":[{"path":"a' } },
        { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 10 } },
      ],
    );
    const turn = finalTurnOf(await collect(provider));

    expect(turn.stopReason === 'tool_use' && turn.toolCalls.length > 0).toBe(false);
  });

  it('sends no tools when the tool list is empty', async () => {
    const seen: Seen = {};
    const provider = providerWith(seen, undefined, [
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    ]);
    await collect(provider, { ...baseParams, tools: [], toolChoice: 'required' });

    expect(seen.body).not.toHaveProperty('tools');
    expect(seen.body).not.toHaveProperty('tool_choice');
  });
});

describe('AnthropicProvider prompt caching (audit R9)', () => {
  it('puts the history breakpoint on the last block of the last message only, and skips empty text', async () => {
    const seen: Seen = {};
    await providerWith(seen).chatWithTools({
      model: 'claude-test',
      messages: [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'second' }],
      tools: [],
    });
    const sent = seen.body?.messages as Array<{ content: unknown }>;
    expect(sent[0]?.content).toBe('first');
    expect(sent[1]?.content).toBe('ok');
    expect(sent[2]?.content).toEqual([{ type: 'text', text: 'second', cache_control: { type: 'ephemeral' } }]);

    const empty: Seen = {};
    await providerWith(empty).chatWithTools({ model: 'claude-test', messages: [{ role: 'user', content: '' }], tools: [] });
    expect(JSON.stringify(empty.body?.messages)).not.toContain('cache_control');
  });

  const tools = [
    { name: 'a', description: 'A', inputSchema: { type: 'object' } },
    { name: 'b', description: 'B', inputSchema: { type: 'object' } },
  ];
  const params: ChatWithToolsParams = {
    model: 'claude-test',
    messages: [{ role: 'system', content: 'You are an agent.' }, { role: 'user', content: 'hi' }],
    tools,
  };

  it('marks the system block and only the last tool as cacheable, on both request paths', async () => {
    for (const mode of ['create', 'stream'] as const) {
      const seen: Seen = {};
      const provider = providerWith(seen, EMPTY_RESPONSE, [{ type: 'message_start', message: { usage: { input_tokens: 1 } } }, { type: 'message_stop' }]);
      if (mode === 'create') await provider.chatWithTools(params);
      else await collect(provider, params);
      expect(seen.body?.system).toEqual([{ type: 'text', text: 'You are an agent.', cache_control: { type: 'ephemeral' } }]);
      const sent = seen.body?.tools as Array<Record<string, unknown>>;
      expect(sent[0]).not.toHaveProperty('cache_control');
      expect(sent[1]?.cache_control).toEqual({ type: 'ephemeral' });
    }
  });

  it('sends cache fields to a custom Anthropic-compatible endpoint by default (decided with the user)', async () => {
    const seen: Seen = {};
    const provider = new AnthropicProvider({ apiKey: 'test-key', endpoint: 'https://gateway.example.test/v1' });
    (provider as unknown as { client: unknown }).client = { messages: { create: async (body: Record<string, unknown>) => { seen.body = body; return EMPTY_RESPONSE; } } };
    await provider.chatWithTools(params);
    expect(seen.body?.system).toEqual([{ type: 'text', text: 'You are an agent.', cache_control: { type: 'ephemeral' } }]);
  });

  it('streams again without cache fields when the endpoint rejects them on the first read', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const provider = new AnthropicProvider({ apiKey: 'test-key', endpoint: 'https://gateway.example.test/v1' });
    const rejection = Object.assign(new Error('400 Extra inputs are not permitted: system.0.cache_control'), { status: 400 });
    (provider as unknown as { client: unknown }).client = {
      messages: {
        stream: (body: Record<string, unknown>) => {
          bodies.push(JSON.parse(JSON.stringify(body)));
          const cached = JSON.stringify(body).includes('cache_control');
          return (async function* () {
            if (cached) throw rejection;
            yield { type: 'message_start', message: { usage: { input_tokens: 3 } } };
            yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'hello' } };
            yield { type: 'message_stop' };
          })();
        },
      },
    };
    const events = await collect(provider, params);
    expect(bodies).toHaveLength(2);
    expect(JSON.stringify(bodies[0])).toContain('cache_control');
    expect(JSON.stringify(bodies[1])).not.toContain('cache_control');
    expect(finalTurnOf(events).text).toBe('hello');
    // Remembered: the next call goes out without the field at once.
    await collect(provider, params);
    expect(bodies).toHaveLength(3);
    expect(JSON.stringify(bodies[2])).not.toContain('cache_control');
  });

  it('does not retry a stream that fails for another reason', async () => {
    let calls = 0;
    const provider = new AnthropicProvider({ apiKey: 'test-key', endpoint: 'https://gateway.example.test/v1' });
    (provider as unknown as { client: unknown }).client = {
      messages: {
        stream: () => {
          calls += 1;
          return (async function* () {
            throw Object.assign(new Error('overloaded'), { status: 529 });
          })();
        },
      },
    };
    await expect(collect(provider, params)).rejects.toThrow('overloaded');
    expect(calls).toBe(1);
  });

  it('sends no cache fields when the operator turns caching off', async () => {
    const before = process.env.CODE_SPACE_PROMPT_CACHING;
    process.env.CODE_SPACE_PROMPT_CACHING = 'off';
    try {
      const seen: Seen = {};
      const provider = new AnthropicProvider({ apiKey: 'test-key', endpoint: 'https://gateway.example.test/v1' });
      (provider as unknown as { client: unknown }).client = { messages: { create: async (body: Record<string, unknown>) => { seen.body = body; return EMPTY_RESPONSE; } } };
      await provider.chatWithTools(params);
      expect(seen.body?.system).toBe('You are an agent.');
      expect(JSON.stringify(seen.body?.tools)).not.toContain('cache_control');
    } finally {
      if (before === undefined) delete process.env.CODE_SPACE_PROMPT_CACHING;
      else process.env.CODE_SPACE_PROMPT_CACHING = before;
    }
  });
});

describe('a gateway that rejects cache_control is remembered per endpoint (QA2 F3)', () => {
  beforeEach(() => resetPromptCachingRejections());
  afterEach(() => {
    resetPromptCachingRejections();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const rejection = Object.assign(new Error('400 Extra inputs are not permitted: system.0.cache_control'), { status: 400 });
  const params: ChatWithToolsParams = {
    model: 'claude-test',
    messages: [{ role: 'system', content: 'You are an agent.' }, { role: 'user', content: 'hi' }],
    tools: [{ name: 'read_file', description: 'Read a file', inputSchema: { type: 'object', properties: {} } }] as ChatWithToolsParams['tools'],
  };

  function withEndpoint(endpoint: string, bodies: Array<Record<string, unknown>>, rejects = true): AnthropicProvider {
    const provider = new AnthropicProvider({ apiKey: 'test-key', endpoint });
    (provider as unknown as { client: unknown }).client = {
      messages: {
        create: async (body: Record<string, unknown>) => {
          bodies.push(JSON.parse(JSON.stringify(body)));
          if (rejects && JSON.stringify(body).includes('cache_control')) throw rejection;
          return EMPTY_RESPONSE;
        },
      },
    };
    return provider;
  }

  it('a new provider object for the same endpoint sends no cache field, so there is no failed round trip per call', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const first: Array<Record<string, unknown>> = [];
    await withEndpoint('https://gw-a.example.test/v1', first).chatWithTools(params);
    expect(first).toHaveLength(2); // the rejected call, then the retry without the field
    const second: Array<Record<string, unknown>> = [];
    await withEndpoint('https://gw-a.example.test/v1', second).chatWithTools(params);
    expect(second).toHaveLength(1);
    expect(JSON.stringify(second[0])).not.toContain('cache_control');
    await withEndpoint('https://gw-a.example.test/v1', []).chatWithTools(params);
    expect(warn).toHaveBeenCalledTimes(1); // one notice for the endpoint, not one per call
  });

  it('does not switch caching off for a different endpoint', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await withEndpoint('https://gw-a.example.test/v1', []).chatWithTools(params);
    const other: Array<Record<string, unknown>> = [];
    await withEndpoint('https://gw-b.example.test/v1', other, false).chatWithTools(params);
    expect(JSON.stringify(other[0])).toContain('cache_control');
  });

  it('tries the field again after the retention time, on the same provider object', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers();
    const bodies: Array<Record<string, unknown>> = [];
    const provider = withEndpoint('https://gw-c.example.test/v1', bodies);
    await provider.chatWithTools(params);
    bodies.length = 0;
    await provider.chatWithTools(params);
    expect(JSON.stringify(bodies[0])).not.toContain('cache_control');
    vi.advanceTimersByTime(CACHE_REJECTION_MS + 1_000);
    bodies.length = 0;
    await provider.chatWithTools(params).catch(() => undefined);
    expect(JSON.stringify(bodies[0])).toContain('cache_control');
  });
});

describe('a stream cut off inside a tool call never runs half-written arguments (fault F5)', () => {
  afterEach(() => resetPromptCachingRejections());

  const params: ChatWithToolsParams = {
    model: 'claude-test',
    messages: [{ role: 'system', content: 'You are an agent.' }, { role: 'user', content: 'hi' }],
    tools: [{ name: 'write_file', description: 'Write a file', inputSchema: { type: 'object', properties: {} } }] as ChatWithToolsParams['tools'],
  };

  function streamOf(parts: string[], stop: string) {
    const provider = new AnthropicProvider({ apiKey: 'test-key', endpoint: 'https://gateway.example.test/v1' });
    (provider as unknown as { client: unknown }).client = {
      messages: {
        stream: () =>
          (async function* () {
            yield { type: 'message_start', message: { usage: { input_tokens: 3 } } };
            yield { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call-1', name: 'write_file', input: {} } };
            for (const piece of parts) yield { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: piece } };
            yield { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 9 } };
            yield { type: 'message_stop' };
          })(),
      },
    };
    return provider;
  }

  it('turns a cut-off argument string into a max_tokens turn, even when the stream says tool_use', async () => {
    const provider = streamOf(['{"path":"a.ts","content":"export const x = '], 'tool_use');
    const turn = finalTurnOf(await collect(provider, params));
    expect(turn.stopReason).toBe('max_tokens');
  });

  it('keeps a complete argument string a normal tool_use turn with the parsed input', async () => {
    const provider = streamOf(['{"path":"a.ts",', '"content":"ok"}'], 'tool_use');
    const turn = finalTurnOf(await collect(provider, params));
    expect(turn.stopReason).toBe('tool_use');
    expect(turn.toolCalls[0]?.input).toEqual({ path: 'a.ts', content: 'ok' });
  });

  it('treats arguments that parse to something other than an object as broken', async () => {
    const provider = streamOf(['"just a string"'], 'tool_use');
    const turn = finalTurnOf(await collect(provider, params));
    expect(turn.stopReason).toBe('max_tokens');
  });
});
