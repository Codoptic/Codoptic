// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiProvider } from '../gemini';
import type { AssistantTurn, ChatMessage, ChatWithToolsParams } from '../types';

interface SeenCall {
  modelArgs?: Record<string, unknown>;
  request?: Record<string, unknown>;
  options?: { signal?: AbortSignal };
}

interface FakeResponse {
  text?: () => string;
  functionCalls?: () => Array<{ name: string; args?: Record<string, unknown> }> | undefined;
  candidates?: Array<{ finishReason?: string }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number; cachedContentTokenCount?: number };
}

/** Fakes the SDK client: records what getGenerativeModel and generateContent receive, returns `response`. */
function providerWith(response: FakeResponse, seen: SeenCall, failWith?: Error): GeminiProvider {
  const provider = new GeminiProvider({ apiKey: 'test-key' } as never);
  (provider as unknown as { client: unknown }).client = {
    getGenerativeModel: (modelArgs: Record<string, unknown>) => {
      seen.modelArgs = modelArgs;
      return {
        generateContent: async (request: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
          seen.request = request;
          seen.options = options;
          if (failWith) throw failWith;
          return { response };
        },
      };
    },
  };
  return provider;
}

const textOnly = (text: string, finishReason = 'STOP'): FakeResponse => ({
  text: () => text,
  functionCalls: () => undefined,
  candidates: [{ finishReason }],
});

const baseParams: ChatWithToolsParams = { model: 'gemini-test', messages: [{ role: 'user', content: 'hi' }], tools: [] };

async function turnFor(provider: GeminiProvider, params: Partial<ChatWithToolsParams> = {}): Promise<AssistantTurn> {
  return provider.chatWithTools({ ...baseParams, ...params });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GeminiProvider.chatWithTools request mapping', () => {
  it('moves system messages into systemInstruction and maps user/assistant roles', async () => {
    const seen: SeenCall = {};
    const provider = providerWith(textOnly('ok'), seen);
    const messages: ChatMessage[] = [
      { role: 'system', content: 'be brief' },
      { role: 'system', content: 'be kind' },
      { role: 'user', content: 'question' },
      { role: 'assistant', content: 'answer' },
    ];
    await turnFor(provider, { messages });
    expect(seen.modelArgs?.systemInstruction).toBe('be brief\n\nbe kind');
    expect(seen.request?.contents).toEqual([
      { role: 'user', parts: [{ text: 'question' }] },
      { role: 'model', parts: [{ text: 'answer' }] },
    ]);
  });

  it('maps tool declarations, dropping additionalProperties and folding nullable type arrays', async () => {
    const seen: SeenCall = {};
    const provider = providerWith(textOnly('ok'), seen);
    await turnFor(provider, {
      tools: [
        {
          name: 'read_file',
          description: 'Read a file',
          inputSchema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              path: { type: 'string' },
              limit: { type: ['integer', 'null'] },
            },
            required: ['path'],
          },
        },
      ],
    });
    expect(seen.modelArgs?.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'read_file',
            description: 'Read a file',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                limit: { type: 'integer', nullable: true },
              },
              required: ['path'],
            },
          },
        ],
      },
    ]);
  });

  it('omits the tools key when no tools are offered', async () => {
    const seen: SeenCall = {};
    await turnFor(providerWith(textOnly('ok'), seen), { tools: [] });
    expect(seen.modelArgs).not.toHaveProperty('tools');
  });

  it('maps assistant tool calls to model functionCall parts and tool results to function responses', async () => {
    const seen: SeenCall = {};
    const provider = providerWith(textOnly('ok'), seen);
    await turnFor(provider, {
      messages: [
        { role: 'user', content: 'read it' },
        {
          role: 'assistant',
          content: 'reading',
          toolCalls: [{ id: 'read_file#0', name: 'read_file', input: { path: 'a.ts' } }],
        },
        {
          role: 'tool',
          content: '',
          toolResults: [
            { toolCallId: 'read_file#0', content: 'contents' },
            { toolCallId: 'read_file#1', content: 'missing', isError: true },
          ],
        },
      ],
    });
    expect(seen.request?.contents).toEqual([
      { role: 'user', parts: [{ text: 'read it' }] },
      {
        role: 'model',
        parts: [{ text: 'reading' }, { functionCall: { name: 'read_file', args: { path: 'a.ts' } } }],
      },
      {
        role: 'function',
        parts: [
          { functionResponse: { name: 'read_file', response: { content: 'contents' } } },
          { functionResponse: { name: 'read_file', response: { content: 'missing', error: true } } },
        ],
      },
    ]);
  });

  it('caps output with the requested maxTokens', async () => {
    const seen: SeenCall = {};
    await turnFor(providerWith(textOnly('ok'), seen), { maxTokens: 321 });
    expect(seen.modelArgs?.generationConfig).toEqual({ maxOutputTokens: 321 });
  });
});

describe('GeminiProvider.chatWithTools response parsing', () => {
  it('turns functionCall parts into tool calls with parsed args and stopReason tool_use', async () => {
    const provider = providerWith(
      {
        text: () => '  I will look.  ',
        functionCalls: () => [
          { name: 'read_file', args: { path: 'a.ts' } },
          { name: 'search_text', args: { query: 'x' } },
        ],
        candidates: [{ finishReason: 'STOP' }],
      },
      {},
    );
    const turn = await turnFor(provider);
    expect(turn.text).toBe('I will look.');
    expect(turn.stopReason).toBe('tool_use');
    expect(turn.toolCalls).toEqual([
      { id: 'read_file#0', name: 'read_file', input: { path: 'a.ts' } },
      { id: 'search_text#1', name: 'search_text', input: { query: 'x' } },
    ]);
  });

  it('defaults a functionCall without args to an empty input object', async () => {
    const provider = providerWith(
      { text: () => '', functionCalls: () => [{ name: 'list_files' }], candidates: [{ finishReason: 'STOP' }] },
      {},
    );
    const turn = await turnFor(provider);
    expect(turn.toolCalls).toEqual([{ id: 'list_files#0', name: 'list_files', input: {} }]);
  });

  it('maps finish reasons for plain text answers', async () => {
    const cases: Array<[string, AssistantTurn['stopReason']]> = [
      ['STOP', 'end_turn'],
      ['MAX_TOKENS', 'max_tokens'],
      ['SAFETY', 'refusal'],
      ['RECITATION', 'refusal'],
    ];
    for (const [finish, expected] of cases) {
      const turn = await turnFor(providerWith(textOnly('answer', finish), {}));
      expect(turn.stopReason, finish).toBe(expected);
      expect(turn.toolCalls).toEqual([]);
    }
  });

  it('treats text returned with no calls and no finish reason as end_turn', async () => {
    const turn = await turnFor(providerWith(textOnly('hello'), {}));
    expect(turn).toMatchObject({ text: 'hello', stopReason: 'end_turn', toolCalls: [] });
  });

  it('survives a response whose text() throws (function-call-only responses) with empty text', async () => {
    const provider = providerWith(
      {
        text: () => {
          throw new Error('no text parts');
        },
        functionCalls: () => [{ name: 'noop', args: {} }],
        candidates: [{ finishReason: 'STOP' }],
      },
      {},
    );
    const turn = await turnFor(provider);
    expect(turn.text).toBe('');
    expect(turn.stopReason).toBe('tool_use');
  });
});

describe('GeminiProvider.chatWithTools usage', () => {
  it('maps usageMetadata to promptTokens, completionTokens and totalTokens', async () => {
    const provider = providerWith(
      { ...textOnly('ok'), usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 45, totalTokenCount: 945 } },
      {},
    );
    const turn = await turnFor(provider);
    expect(turn.usage).toEqual({ promptTokens: 900, completionTokens: 45, totalTokens: 945 });
  });

  it('maps cachedContentTokenCount to cachedTokens, so the cache is visible per turn', async () => {
    const provider = providerWith(
      { ...textOnly('ok'), usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 45, totalTokenCount: 945, cachedContentTokenCount: 600 } },
      {},
    );
    const turn = await turnFor(provider);
    expect(turn.usage).toEqual({ promptTokens: 900, completionTokens: 45, totalTokens: 945, cachedTokens: 600 });
  });

  it('leaves usage undefined when the response carries no usageMetadata', async () => {
    const turn = await turnFor(providerWith(textOnly('ok'), {}));
    expect(turn.usage).toBeUndefined();
  });
});

describe('GeminiProvider timeout and cancellation', () => {
  it('bounds each call with a 180 second timeout signal', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    const seen: SeenCall = {};
    await turnFor(providerWith(textOnly('ok'), seen));
    expect(timeoutSpy).toHaveBeenCalledWith(180_000);
    expect(seen.options?.signal).toBeInstanceOf(AbortSignal);
    expect(seen.options?.signal?.aborted).toBe(false);
  });

  it('passes a request signal that is already aborted when the caller had cancelled', async () => {
    const seen: SeenCall = {};
    const controller = new AbortController();
    controller.abort();
    await turnFor(providerWith(textOnly('ok'), seen), { signal: controller.signal });
    expect(seen.options?.signal?.aborted).toBe(true);
  });
});

describe('GeminiProvider.chat and validate', () => {
  it('chat sends the final user message with prior turns as history and returns text', async () => {
    const seen: SeenCall = {};
    const startChatArgs: Array<Record<string, unknown>> = [];
    const provider = new GeminiProvider({ apiKey: 'test-key' } as never);
    (provider as unknown as { client: unknown }).client = {
      getGenerativeModel: (modelArgs: Record<string, unknown>) => {
        seen.modelArgs = modelArgs;
        return {
          startChat: (args: Record<string, unknown>) => {
            startChatArgs.push(args);
            return {
              sendMessage: async (text: string) => {
                seen.request = { text };
                return { response: { text: () => 'reply' } };
              },
            };
          },
        };
      },
    };
    const reply = await provider.chat({
      model: 'gemini-test',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'one' },
        { role: 'assistant', content: 'two' },
        { role: 'user', content: 'three' },
      ],
      jsonSchema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' } } },
    });
    expect(reply).toBe('reply');
    expect(seen.modelArgs?.systemInstruction).toBe('sys');
    expect(seen.modelArgs?.generationConfig).toEqual({
      responseMimeType: 'application/json',
      responseSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    });
    expect(startChatArgs[0]?.history).toEqual([
      { role: 'user', parts: [{ text: 'one' }] },
      { role: 'model', parts: [{ text: 'two' }] },
    ]);
    expect(seen.request?.text).toBe('three');
  });

  it('validate reports ok for a successful ping and the error message on failure', async () => {
    expect(await providerWith(textOnly('pong'), {}).validate('gemini-test')).toEqual({ ok: true });
    const failed = await providerWith(textOnly('x'), {}, new Error('quota exceeded')).validate('gemini-test');
    expect(failed).toEqual({ ok: false, error: 'quota exceeded' });
  });
});

describe('GeminiProvider truncated and malformed turns (audit R13)', () => {
  it('reports max_tokens, not tool_use, when a turn with function calls was cut off', async () => {
    const provider = providerWith(
      { text: () => '', functionCalls: () => [{ name: 'edit_file', args: { path: 'a.ts' } }], candidates: [{ finishReason: 'MAX_TOKENS' }] },
      {},
    );
    const turn = await turnFor(provider);
    expect(turn.stopReason).toBe('max_tokens');
  });

  it('retries once on MALFORMED_FUNCTION_CALL and uses the second answer', async () => {
    let calls = 0;
    const provider = new GeminiProvider({ apiKey: 'test-key' } as never);
    (provider as unknown as { client: unknown }).client = {
      getGenerativeModel: () => ({
        generateContent: async () => {
          calls += 1;
          return {
            response:
              calls === 1
                ? { text: () => '', functionCalls: () => undefined, candidates: [{ finishReason: 'MALFORMED_FUNCTION_CALL' }] }
                : { text: () => '', functionCalls: () => [{ name: 'list_files', args: {} }], candidates: [{ finishReason: 'STOP' }] },
          };
        },
      }),
    };
    const turn = await turnFor(provider);
    expect(calls).toBe(2);
    expect(turn.toolCalls).toHaveLength(1);
    expect(turn.stopReason).toBe('tool_use');
  });

  it('surfaces a persistent malformed function call as an error turn with a readable message', async () => {
    const turn = await turnFor(
      providerWith({ text: () => '', functionCalls: () => undefined, candidates: [{ finishReason: 'MALFORMED_FUNCTION_CALL' }] }, {}),
    );
    expect(turn.stopReason).toBe('error');
    expect(turn.text).toMatch(/malformed function call/);
    expect(turn.toolCalls).toEqual([]);
  });
});
