/**
 * Ollama through its own `/api/chat`, not the OpenAI-compatible route. Measured on Ollama 0.40 (25 Dec 2026):
 * `/v1/chat/completions` ignores `options`, so it reloads the model at the server's default window whatever was asked,
 * and a longer prompt is cut to fit without a word. `/api/chat` takes `num_ctx`, and with `truncate: false` it refuses
 * an over-long prompt, which the agent loop answers by compacting.
 *
 * Every call streams, including the ones that only want the end: Node's fetch gives up after 300 s without response
 * headers, and a local model can take longer than that to finish a reply.
 */
import { thinkWire } from './effort';
import { prepareLocalModel } from '@/lib/local-models/prepare';
import { openAiBaseUrl, serverRoot } from '@/lib/local-models/runtimes';
import { resolveMaxTokens } from './maxTokens';
import { makeRetryError } from './retry';
import { runToolShimTurn } from './toolShim';
import { buildOpenAIToolSpecs, parseToolArguments, safeParseJson } from './openaiCompat';
import type {
  AssistantTurn,
  ChatMessage,
  ChatParams,
  ChatWithToolsParams,
  ChatWithToolsStreamEvent,
  Provider,
  ProviderConfig,
  ToolCall,
  ValidationResult,
} from './types';

/** Longest wait for the next line: loading a large model into memory is silent for minutes. */
const IDLE_MS = 600_000;
/** How long Ollama keeps the model loaded after a turn, so the next one does not reload it. */
const KEEP_ALIVE = '30m';

interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: Array<{ id: string; function: { name: string; arguments: Record<string, unknown> } }>;
  tool_name?: string;
  tool_call_id?: string;
}

interface OllamaChunk {
  error?: string;
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  message?: {
    content?: string;
    thinking?: string;
    tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: unknown } }>;
  };
}

export function buildOllamaMessages(messages: ChatMessage[]): OllamaMessage[] {
  const out: OllamaMessage[] = [];
  const toolNames = new Map<string, string>();
  for (const message of messages) {
    if (message.role === 'tool') {
      const results = message.toolResults ?? [];
      for (const result of results) {
        out.push({
          role: 'tool',
          tool_name: toolNames.get(result.toolCallId) ?? 'tool',
          tool_call_id: result.toolCallId,
          content: result.isError ? `ERROR: ${result.content}` : result.content,
        });
      }
      const pictures = results.flatMap((result) => result.images ?? []);
      if (pictures.length) out.push({ role: 'user', content: 'The tool results above returned these images.', images: pictures.map((p) => p.data) });
      continue;
    }
    if (message.role === 'assistant' && message.toolCalls?.length) {
      for (const call of message.toolCalls) toolNames.set(call.id, call.name);
      out.push({
        role: 'assistant',
        content: message.content ?? '',
        tool_calls: message.toolCalls.map((call) => ({ id: call.id, function: { name: call.name, arguments: call.input ?? {} } })),
      });
      continue;
    }
    out.push({
      role: message.role,
      content: message.content,
      ...(message.images?.length ? { images: message.images.map((image) => image.data) } : {}),
    });
  }
  return out;
}

/** Node words a dropped connection as `terminated` or `fetch failed`, which tells a person nothing. */
export function lostConnection(err: unknown): unknown {
  if (!(err instanceof TypeError) || !/terminated|fetch failed/i.test(err.message)) return err;
  return Object.assign(new Error('The connection to the model server was lost. Check that it is still running.', { cause: err }), { status: 503 });
}

/** Newline-delimited JSON, with a limit on the silence between lines. */
async function* readLines(body: ReadableStream<Uint8Array>, idleMs: number): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(`Ollama sent nothing for ${Math.round(idleMs / 1000)} s`), { status: 504, timedOut: true })), idleMs);
      });
      const { value, done } = await Promise.race([reader.read(), idle])
        .catch((err: unknown) => {
          throw lostConnection(err);
        })
        .finally(() => clearTimeout(timer));
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) yield line;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) yield buffer.trim();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

const NO_TOOLS = /does not support tools/i;
const NO_THINKING = /does not support thinking/i;

export class OllamaProvider implements Provider {
  id = 'local' as const;
  private readonly baseUrl: string;
  private readonly root: string;

  constructor(private readonly cfg: ProviderConfig) {
    this.baseUrl = openAiBaseUrl(cfg.endpoint ?? '');
    this.root = serverRoot(this.baseUrl);
  }

  async validate(model: string): Promise<ValidationResult> {
    try {
      const facts = await prepareLocalModel({ baseUrl: this.baseUrl, model, apiKey: this.cfg.apiKey, contextWindow: this.cfg.contextWindow });
      if (!facts.model) return { ok: false, error: `Ollama has no model called "${model}". Download it with: ollama pull ${model || '<model>'}` };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async chat(params: ChatParams): Promise<string> {
    const turn = await this.collect(
      this.stream({ messages: params.messages, model: params.model, tools: [], maxTokens: params.maxTokens, signal: params.signal }, params.jsonSchema),
    );
    return turn.text;
  }

  async chatWithTools(params: ChatWithToolsParams): Promise<AssistantTurn> {
    return this.collect(this.chatWithToolsStream(params));
  }

  async *chatWithToolsStream(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
    const facts = await prepareLocalModel({ baseUrl: this.baseUrl, model: params.model, apiKey: this.cfg.apiKey, contextWindow: this.cfg.contextWindow });
    if (params.tools.length && facts.model?.tools === false) {
      yield* this.shim(params);
      return;
    }
    let started = false;
    try {
      for await (const event of this.stream(params)) {
        started = true;
        yield event;
      }
    } catch (err) {
      if (started || !params.tools.length || !NO_TOOLS.test(err instanceof Error ? err.message : '')) throw err;
      yield* this.shim(params);
    }
  }

  private async *shim(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
    yield { type: 'status', message: `${params.model} cannot call tools natively, so it is asked for them as JSON. A model that supports tools works far better.` };
    const turn = await runToolShimTurn(params.messages, params.tools, (flattened) =>
      this.chat({ model: params.model, messages: flattened, maxTokens: params.maxTokens, signal: params.signal }),
    );
    if (turn.text) yield { type: 'text_delta', delta: turn.text };
    yield { type: 'final', turn };
  }

  private async collect(events: AsyncIterable<ChatWithToolsStreamEvent>): Promise<AssistantTurn> {
    for await (const event of events) if (event.type === 'final') return event.turn;
    throw new Error('Ollama ended the reply early.');
  }

  private async *stream(params: ChatWithToolsParams, format?: Record<string, unknown>): AsyncIterable<ChatWithToolsStreamEvent> {
    const facts = await prepareLocalModel({ baseUrl: this.baseUrl, model: params.model, apiKey: this.cfg.apiKey, contextWindow: this.cfg.contextWindow });
    const window = facts.contextWindow;
    // A reply budget near the whole window would leave the prompt no room.
    const output = resolveMaxTokens({ provider: 'local', requested: params.maxTokens ?? this.cfg.maxTokens });
    const temperature = this.cfg.temperature;
    const body = {
      model: params.model,
      messages: buildOllamaMessages(params.messages),
      stream: true,
      keep_alive: KEEP_ALIVE,
      truncate: false,
      shift: false,
      options: {
        ...(window ? { num_ctx: window } : {}),
        num_predict: window ? Math.min(output, Math.floor(window / 2)) : output,
        ...(temperature !== undefined ? { temperature } : {}),
      },
      ...(params.tools.length && params.toolChoice !== 'none' ? { tools: buildOpenAIToolSpecs(params.tools) } : {}),
      ...(format ? { format } : {}),
      // Only when the person turned thinking off, or a schema holds the shape: qwen3:4b writes its reasoning into the
      // answer when told not to think (live, 25 Dec 2026), so it is never switched off on the harness's own account.
      ...(facts.model?.thinking && (this.cfg.thinking === false || format) ? { think: false } : {}),
      // A level the person picked (effort.ts). Not with a schema, which needs the reasoning off, nor when the local setting is off.
      ...(facts.model?.thinking && !format && this.cfg.thinking !== false && params.thinking !== 'off' ? thinkWire(params.model, params.effort) : {}),
    };

    let res: Response;
    try {
      res = await this.post(body, params.signal);
    } catch (err) {
      if (!('think' in body) || !NO_THINKING.test(err instanceof Error ? err.message : '')) throw err;
      res = await this.post({ ...body, think: undefined }, params.signal);
    }
    if (!res.body) throw new Error('Ollama returned an empty reply.');

    let text = '';
    let broken = false;
    const calls: ToolCall[] = [];
    let last: OllamaChunk | undefined;
    for await (const line of readLines(res.body, IDLE_MS)) {
      if (params.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const chunk = parseToolArguments(line) as OllamaChunk | undefined;
      // A line that is not JSON means part of the reply is missing, so what did arrive cannot be trusted as the answer.
      if (!chunk || typeof chunk !== 'object') throw Object.assign(new Error('Ollama sent a reply line that could not be read.'), { status: 502 });
      if (chunk.error) throw Object.assign(new Error(`Ollama: ${chunk.error}`), { status: 502 });
      if (chunk.message?.thinking) yield { type: 'reasoning_delta', delta: chunk.message.thinking };
      if (chunk.message?.content) {
        text += chunk.message.content;
        yield { type: 'text_delta', delta: chunk.message.content };
      }
      for (const call of chunk.message?.tool_calls ?? []) {
        const name = call.function?.name;
        if (!name) continue;
        const args = call.function?.arguments;
        const unfinished = typeof args === 'string' && args.trim() !== '' && parseToolArguments(args) === undefined;
        const input = typeof args === 'string' ? safeParseJson(args) : ((args ?? {}) as Record<string, unknown>);
        const id = call.id ?? `call_${calls.length}`;
        // Cut-off arguments are never run: the turn counts as cut off.
        broken ||= unfinished;
        calls.push({ id, name, input, ...(unfinished ? { partialArguments: args as string } : {}) });
        yield { type: 'tool_call_delta', toolCallId: id, name, inputDelta: JSON.stringify(input) };
      }
      if (chunk.done) last = chunk;
    }
    // A stream that stops without its closing line was cut off: its tool calls must not run.
    if (!last && !text && !calls.length) throw Object.assign(new Error('Ollama ended the reply without sending anything.'), { status: 502 });
    const cut = broken || !last || last.done_reason === 'length';
    const turn: AssistantTurn = {
      // The reasoning such a model leaked into the reply ends at its closing tag.
      text: 'think' in body ? text.replace(/^[\s\S]*<\/think>\s*/, '') : text,
      toolCalls: calls,
      stopReason: cut ? 'max_tokens' : calls.length ? 'tool_use' : 'end_turn',
      usage: {
        promptTokens: last?.prompt_eval_count,
        completionTokens: last?.eval_count,
        totalTokens: (last?.prompt_eval_count ?? 0) + (last?.eval_count ?? 0),
      },
    };
    yield { type: 'final', turn };
  }

  private async post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(`${this.root}/api/chat`, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', ...(this.cfg.apiKey ? { Authorization: `Bearer ${this.cfg.apiKey}` } : {}) },
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw Object.assign(new Error(`Cannot reach Ollama at ${this.root}. Start it with: ollama serve`, { cause: err }), { status: 503 });
    }
    if (!res.ok) throw await makeRetryError(res);
    return res;
  }
}
