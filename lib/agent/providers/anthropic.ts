import Anthropic from '@anthropic-ai/sdk';
import { effortFieldsFor } from './effort';
import type {
  AssistantTurn,
  ChatMessage,
  ChatParams,
  ChatWithToolsParams,
  ChatWithToolsStreamEvent,
  Provider,
  ProviderConfig,
  ToolCall,
  ToolStopReason,
  ValidationResult,
} from './types';
import { resolveMaxTokens } from './maxTokens';

/** One bounded wait per call: retries and key rotation live in withRetry, not in the SDK (which retried timeouts for up to 30 min). */
const SDK_TIMEOUT_MS = 240_000;

/**
 * Whether requests carry cache_control. On by default for every endpoint (decided with the user): the Anthropic API
 * accepts it, and a gateway that does not is handled by `isCacheControlRejection` below, which retries the call
 * without it and keeps it off for that provider. CODE_SPACE_PROMPT_CACHING=off turns it off outright (audit H6).
 */
export function promptCachingEnabled(_endpoint: string | undefined, env: Record<string, string | undefined> = process.env): boolean {
  const forced = env.CODE_SPACE_PROMPT_CACHING?.trim().toLowerCase();
  return !(forced === 'off' || forced === '0' || forced === 'false');
}

/** How long an endpoint that rejected cache_control is left without it before the field is tried again. */
export const CACHE_REJECTION_MS = 60 * 60_000;
/** Endpoints that rejected cache_control, and when. Per endpoint and shared by every provider object (a fresh one is built per call). */
const cacheRejections = new Map<string, number>();
const endpointKey = (endpoint: string | undefined) => endpoint ?? 'default';

/** Forgets every recorded rejection. For tests. */
export function resetPromptCachingRejections(): void {
  cacheRejections.clear();
}

function cachingAllowed(endpoint: string | undefined, now = Date.now()): boolean {
  if (!promptCachingEnabled(endpoint)) return false;
  const at = cacheRejections.get(endpointKey(endpoint));
  if (at === undefined) return true;
  if (now - at < CACHE_REJECTION_MS) return false;
  cacheRejections.delete(endpointKey(endpoint));
  return true;
}

function recordCacheRejection(endpoint: string | undefined, now = Date.now()): void {
  const key = endpointKey(endpoint);
  // One notice per endpoint, not one per call.
  if (!cacheRejections.has(key)) console.warn(`[anthropic] ${key} rejected cache_control; prompt caching is off for that endpoint for an hour.`);
  cacheRejections.set(key, now);
}

/** True when a 400 says the endpoint does not accept cache_control, so the same call may be retried without it. */
export function isCacheControlRejection(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = (error as { status?: number }).status;
  const message = (error as { message?: string }).message ?? '';
  if (status !== 400 || !/cache[_ ]control/i.test(message)) return false;
  // Only "this endpoint does not take the field". A 400 about how many blocks there are, a bad ttl or the prompt length also
  // names cache_control, and one such error must not switch caching off for the process (QA C-2).
  if (/\b(maximum|too many|at most|exceeds?|ttl|too long)\b/i.test(message)) return false;
  return REJECTS_THE_FIELD.test(message);
}

const REJECTS_THE_FIELD = new RegExp(
  [
    'extra inputs? (is|are) not permitted',
    'unknown (field|parameter|property|argument|key)',
    'unrecogni[sz]ed',
    'unexpected (field|key|property|parameter)',
    'additional properties (are|is) not allowed',
    'not (supported|accepted|allowed|permitted|recognised|recognized)',
    'unsupported',
    'invalid (field|parameter|argument)',
  ].join('|'),
  'i',
);

export class AnthropicProvider implements Provider {
  id = 'anthropic' as const;
  private client: Anthropic;
  private readonly endpoint: string | undefined;

  /** Prompt caching is an Anthropic API feature; an arbitrary compatible endpoint may reject the field. Judged per call. */
  private get promptCaching(): boolean {
    return cachingAllowed(this.endpoint);
  }

  constructor(cfg: ProviderConfig) {
    this.endpoint = cfg.endpoint;
    this.client = new Anthropic({ apiKey: cfg.apiKey, baseURL: cfg.endpoint, maxRetries: 0, timeout: SDK_TIMEOUT_MS });
  }

  async validate(model: string): Promise<ValidationResult> {
    try {
      await this.client.messages.create({
        model,
        max_tokens: 8,
        messages: [{ role: 'user', content: 'ping' }],
      });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: msg };
    }
  }

  async chat(params: ChatParams): Promise<string> {
    const sys = params.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const others = params.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = {
      // Root Cause vs Logic: Anthropic requires max_tokens even for JSON/tool calls, while sampling overrides can still be model-specific. Keep the required output cap explicit and the rest minimal.
      model: params.model,
      max_tokens: 4096,
      messages: others,
      ...(sys ? { system: sys } : {}),
    };
    if (params.jsonSchema) {
      body.tools = [
        { name: 'emit', description: 'emit structured output', input_schema: params.jsonSchema },
      ];
      body.tool_choice = { type: 'tool', name: 'emit' };
    }
    const res = await this.client.messages.create(body, { signal: params.signal });
    if (params.jsonSchema) {
      const toolUse = res.content.find((c) => c.type === 'tool_use');
      if (toolUse && toolUse.type === 'tool_use') {
        return JSON.stringify(toolUse.input);
      }
    }
    const text = res.content
      .filter((c): c is Anthropic.TextBlock => c.type === 'text')
      .map((c) => c.text)
      .join('');
    return text;
  }

  /** The request body for a tool call. `caching` marks the system block, the last message and the last tool cacheable. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private toolsBody(params: ChatWithToolsParams, caching: boolean): any {
    const sys = params.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const messages = toAnthropicMessages(params.messages.filter((m) => m.role !== 'system'));
    if (caching) markLastMessageCacheable(messages);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = {
      model: params.model,
      max_tokens: resolveMaxTokens({ provider: 'anthropic', requested: params.maxTokens }),
      messages,
      ...(sys ? { system: caching ? cachedSystem(sys) : sys } : {}),
    };
    if (params.tools.length) {
      body.tools = params.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      }));
      if (caching) markLastToolCacheable(body.tools);
      if (params.toolChoice === 'required') body.tool_choice = { type: 'any' };
      else if (params.toolChoice === 'none') body.tool_choice = { type: 'none' };
      else body.tool_choice = { type: 'auto' };
    }
    // Only a level the model takes (effort.ts); a model that refuses it is retried without it by the provider index.
    if (params.effort === 'off' || params.thinking !== 'off') Object.assign(body, effortFieldsFor('anthropic', params.model, { effort: params.effort }));
    return body;
  }

  async chatWithTools(params: ChatWithToolsParams): Promise<AssistantTurn> {
    let res: Anthropic.Message;
    try {
      res = await this.client.messages.create(this.toolsBody(params, this.promptCaching), { signal: params.signal });
    } catch (error) {
      if (!this.promptCaching || !isCacheControlRejection(error)) throw error;
      // The endpoint does not take cache_control: stop sending it, and answer this call without it.
      recordCacheRejection(this.endpoint);
      res = await this.client.messages.create(this.toolsBody(params, false), { signal: params.signal });
    }

    const text = res.content
      .filter((c): c is Anthropic.TextBlock => c.type === 'text')
      .map((c) => c.text)
      .join('');
    const toolCalls: ToolCall[] = res.content
      .filter((c): c is Anthropic.ToolUseBlock => c.type === 'tool_use')
      .map((c) => ({ id: c.id, name: c.name, input: (c.input ?? {}) as Record<string, unknown> }));

    let stopReason = mapAnthropicStop(res.stop_reason);
    if (stopReason === 'tool_use' && toolCalls.length === 0) stopReason = 'end_turn';
    return {
      text,
      toolCalls,
      stopReason,
      usage: {
        // Cached input still counts toward the prompt (the streaming path already did this).
        promptTokens: promptTokensOf(res.usage),
        completionTokens: res.usage?.output_tokens,
        totalTokens: (promptTokensOf(res.usage) ?? 0) + (res.usage?.output_tokens ?? 0),
        cachedTokens: (res.usage as { cache_read_input_tokens?: number | null } | undefined)?.cache_read_input_tokens ?? undefined,
      },
    };
  }

  async *chatWithToolsStream(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
    // A rejected cache_control arrives as the first thing the stream does, before any event reaches the caller, so the
    // call can be repeated without it. After the first event a failure is not retried here.
    if (this.promptCaching) {
      const probe = this.client.messages.stream(this.toolsBody(params, true), { signal: params.signal });
      const iterator = probe[Symbol.asyncIterator]();
      let first: IteratorResult<unknown>;
      try {
        first = await iterator.next();
      } catch (error) {
        if (!isCacheControlRejection(error)) throw error;
        recordCacheRejection(this.endpoint);
        yield* this.streamTools(params, false);
        return;
      }
      yield* this.consumeToolStream(iterator, first);
      return;
    }
    yield* this.streamTools(params, false);
  }

  private async *streamTools(params: ChatWithToolsParams, caching: boolean): AsyncIterable<ChatWithToolsStreamEvent> {
    const stream = this.client.messages.stream(this.toolsBody(params, caching), { signal: params.signal });
    const iterator = stream[Symbol.asyncIterator]();
    yield* this.consumeToolStream(iterator, await iterator.next());
  }

  private async *consumeToolStream(iterator: AsyncIterator<unknown>, first: IteratorResult<unknown>): AsyncIterable<ChatWithToolsStreamEvent> {
    const stream = (async function* () {
      let step = first;
      while (!step.done) {
        yield step.value as Anthropic.MessageStreamEvent;
        step = await iterator.next();
      }
    })();
    let text = '';
    let stopReason: ToolStopReason = 'end_turn';
    const toolParts = new Map<number, { id: string; name: string; inputJson: string }>();
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    let cachedTokens: number | undefined;

    for await (const event of stream) {
      if (event.type === 'message_start') {
        // The installed SDK's Usage type predates the prompt-cache fields; read them loosely.
        const usage = event.message.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
        // Cached reads and writes are still input the model processed.
        promptTokens = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
        cachedTokens = usage.cache_read_input_tokens ?? undefined;
        completionTokens = usage.output_tokens ?? completionTokens;
      } else if (event.type === 'content_block_start') {
        if (event.content_block.type === 'text' && event.content_block.text) {
          text += event.content_block.text;
          yield { type: 'text_delta', delta: event.content_block.text };
        } else if (event.content_block.type === 'tool_use') {
          toolParts.set(event.index, {
            id: event.content_block.id,
            name: event.content_block.name,
            inputJson: '',
          });
          yield { type: 'tool_call_delta', toolCallId: event.content_block.id, name: event.content_block.name };
        }
      } else if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') {
          text += event.delta.text;
          yield { type: 'text_delta', delta: event.delta.text };
        } else if (event.delta.type === 'input_json_delta') {
          const current = toolParts.get(event.index);
          if (current) {
            current.inputJson += event.delta.partial_json;
            yield { type: 'tool_call_delta', toolCallId: current.id, name: current.name, inputDelta: event.delta.partial_json };
          }
        }
      } else if (event.type === 'message_delta') {
        stopReason = mapAnthropicStop(event.delta.stop_reason);
        if (typeof event.usage?.output_tokens === 'number') completionTokens = event.usage.output_tokens;
      }
    }

    const toolCalls: ToolCall[] = Array.from(toolParts.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, call]) => ({ id: call.id, name: call.name, input: parseAnthropicToolInput(call.inputJson) }));
    // A turn cut off at the output limit stays max_tokens even with (partial) tool calls, so the
    // loop never executes half-written arguments.
    // Arguments that never finished arriving must not run as an empty call.
    if ([...toolParts.values()].some((call) => hasBrokenInput(call.inputJson))) stopReason = 'max_tokens';
    if (toolCalls.length && stopReason !== 'max_tokens') stopReason = 'tool_use';
    const usage =
      promptTokens !== undefined || completionTokens !== undefined
        ? { promptTokens, completionTokens, totalTokens: (promptTokens ?? 0) + (completionTokens ?? 0), cachedTokens }
        : undefined;
    yield { type: 'final', turn: { text, toolCalls, stopReason, usage } };
  }
}

function mapAnthropicStop(reason: string | null): ToolStopReason {
  switch (reason) {
    case 'tool_use':
      return 'tool_use';
    case 'max_tokens':
      return 'max_tokens';
    case 'refusal':
      return 'refusal';
    default:
      return 'end_turn';
  }
}

/**
 * Build Anthropic message turns from our neutral history. Assistant turns with
 * tool calls become text + tool_use blocks; a `tool` message becomes a single
 * user turn carrying one tool_result block per result.
 */
export function toAnthropicMessages(messages: ChatMessage[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      const content = (message.toolResults ?? []).map((result) => ({
        type: 'tool_result' as const,
        tool_use_id: result.toolCallId,
        content: result.images?.length
          ? [
              { type: 'text' as const, text: result.content },
              ...result.images.map((image) => ({
                type: 'image' as const,
                source: { type: 'base64' as const, media_type: image.mediaType as 'image/png', data: image.data },
              })),
            ]
          : result.content,
        ...(result.isError ? { is_error: true } : {}),
      }));
      out.push({ role: 'user', content });
      continue;
    }
    if (message.role === 'assistant' && message.toolCalls?.length) {
      const blocks: Array<Anthropic.TextBlockParam | Anthropic.ToolUseBlockParam> = [];
      if (message.content) blocks.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls) {
        blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input ?? {} });
      }
      out.push({ role: 'assistant', content: blocks });
      continue;
    }
    if (message.role === 'user' && message.images?.length) {
      out.push({
        role: 'user',
        content: [
          { type: 'text', text: message.content },
          ...message.images.map((image) => ({
            type: 'image' as const,
            source: { type: 'base64' as const, media_type: image.mediaType as 'image/png', data: image.data },
          })),
        ],
      });
      continue;
    }
    out.push({ role: message.role as 'user' | 'assistant', content: message.content });
  }
  return out;
}

/**
 * The system prompt and tool list are identical on every turn of a run, so mark them cacheable: later turns
 * read them at a fraction of the input price and latency. A breakpoint on the last tool caches all tools; one
 * on the system block caches tools plus system (cache order is tools, system, messages).
 */
function cachedSystem(text: string): Array<{ type: 'text'; text: string; cache_control: { type: 'ephemeral' } }> {
  return [{ type: 'text', text, cache_control: { type: 'ephemeral' } }];
}

function markLastToolCacheable(tools: Array<Record<string, unknown>>): void {
  const last = tools[tools.length - 1];
  if (last) last.cache_control = { type: 'ephemeral' };
}

/**
 * A breakpoint on the last block of the last message caches the whole conversation so far; the next turn
 * appends to it and reads that prefix from the cache. Three breakpoints in use (tools, system, history) of the
 * four the API allows.
 */
function markLastMessageCacheable(messages: Anthropic.MessageParam[]): void {
  const last = messages[messages.length - 1];
  if (!last) return;
  if (typeof last.content === 'string') {
    if (!last.content) return; // the API rejects cache_control on an empty text block
    // The installed SDK's types predate cache_control; the API accepts it.
    last.content = [{ type: 'text', text: last.content, cache_control: { type: 'ephemeral' } } as Anthropic.TextBlockParam];
    return;
  }
  const block = last.content[last.content.length - 1] as { cache_control?: { type: 'ephemeral' } } | undefined;
  if (block) block.cache_control = { type: 'ephemeral' };
}

function promptTokensOf(usage: { input_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | undefined): number | undefined {
  if (!usage || usage.input_tokens === undefined) return undefined;
  return usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
}

/** True when a streamed tool call carried arguments that do not parse to an object: the stream was cut mid-JSON. */
function hasBrokenInput(value: string): boolean {
  if (!value.trim()) return false;
  try {
    const parsed = JSON.parse(value) as unknown;
    return !(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
  } catch {
    return true;
  }
}

function parseAnthropicToolInput(value: string): Record<string, unknown> {
  if (!value.trim()) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
