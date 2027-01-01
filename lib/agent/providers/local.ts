/**
 * Local model provider. Ollama gets its own adapter (ollama.ts); vLLM, LM Studio, llama.cpp, SGLang, MLX, Jan, LocalAI and
 * anything else with an OpenAI-compatible `/v1` share the streaming adapter here.
 */
import { prepareLocalModel } from '@/lib/local-models/prepare';
import { isOllama } from '@/lib/local-models/probe';
import { openAiBaseUrl } from '@/lib/local-models/runtimes';
import { OllamaProvider, lostConnection } from './ollama';
import { OpenAICompatibleProvider } from './openaiCompatibleProvider';
import { resolveMaxTokens } from './maxTokens';
import { runToolShimTurn } from './toolShim';
import type {
  AssistantTurn,
  ChatParams,
  ChatWithToolsParams,
  ChatWithToolsStreamEvent,
  Provider,
  ProviderConfig,
  ValidationResult,
} from './types';

/** Local hardware is slow: the first words of a long prompt can take minutes. */
const LOCAL_TIMEOUT_MS = 600_000;

/** A server's refusal of the `tools` field, as vLLM, llama.cpp and LM Studio word it. Anything else is a real error. */
export function isToolsRefusal(err: unknown): boolean {
  const e = err as { status?: number; message?: string } | undefined;
  if (!e?.message || (e.status !== 400 && e.status !== 404 && e.status !== 422 && e.status !== 500 && e.status !== 501)) return false;
  return /\btools?\b|tool[-_ ](choice|call|use)|jinja|function[-_ ]call/i.test(e.message) && !/context|too long|maximum.{0,20}token/i.test(e.message);
}

/** What to change on the server so tools work, in the words of the server's own refusal. */
export function toolsFix(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/enable-auto-tool-choice|tool-call-parser/i.test(message)) return 'Restart vLLM with --enable-auto-tool-choice --tool-call-parser <parser for your model>.';
  if (/jinja/i.test(message)) return 'Restart llama-server with --jinja.';
  return 'Use a model and server settings that support tool calling.';
}

/** A thinking model on a server that does not separate its reasoning writes it into the reply, where it is not the answer. */
export function withoutThinking(text: string): string {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, '');
}

/** Servers and models that refused `tools` in this process, so each turn does not ask and fail again. */
const withoutTools = new Set<string>();

export function resetToolRefusals(): void {
  withoutTools.clear();
}

class CompatLocalProvider extends OpenAICompatibleProvider {
  id = 'local' as const;
  private readonly temperature?: number;

  constructor(private readonly cfg: ProviderConfig) {
    const base = openAiBaseUrl(cfg.endpoint ?? '');
    super({ ...cfg, endpoint: base, apiKey: cfg.apiKey || 'local' }, base, {
      requestTimeoutMs: LOCAL_TIMEOUT_MS,
      streamIdleTimeoutMs: LOCAL_TIMEOUT_MS,
    });
    this.temperature = cfg.temperature;
  }

  protected override adaptBody(body: Record<string, unknown>): Record<string, unknown> {
    return this.temperature === undefined ? body : { ...body, temperature: this.temperature };
  }

  protected override outputTokens(requested?: number): number {
    return resolveMaxTokens({ provider: 'local', requested: requested ?? this.cfg.maxTokens });
  }

  protected override thinkingSwitch(): Record<string, unknown> {
    return { chat_template_kwargs: { enable_thinking: false } };
  }

  private async prepared(model: string) {
    return prepareLocalModel({ baseUrl: this.baseUrl, model, apiKey: this.cfg.apiKey, contextWindow: this.cfg.contextWindow });
  }

  /** A reply budget over half the window is refused outright by vLLM once the prompt is added. */
  private async budgeted(asked: ChatWithToolsParams): Promise<ChatWithToolsParams> {
    // The shared adapter sends the thinking switch, and drops it for a server that refuses it.
    const params: ChatWithToolsParams = this.cfg.thinking === false ? { ...asked, thinking: 'off' } : asked;
    const { contextWindow } = await this.prepared(params.model);
    if (!contextWindow) return params;
    return { ...params, maxTokens: Math.min(this.outputTokens(params.maxTokens), Math.floor(contextWindow / 2)) };
  }

  override async validate(model: string): Promise<ValidationResult> {
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: this.cfg.apiKey ? { Authorization: `Bearer ${this.cfg.apiKey}` } : {},
      });
      if (!res.ok) return { ok: false, error: `The server at ${this.baseUrl} answered HTTP ${res.status}.` };
      const listed = ((await res.json()) as { data?: Array<{ id?: string }> }).data?.map((m) => m.id) ?? [];
      if (model && listed.length && !listed.includes(model)) {
        return { ok: false, error: `The server does not list "${model}". It has: ${listed.slice(0, 5).join(', ')}.` };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: `Cannot reach a model server at ${this.baseUrl}. Check that it is running.` };
    }
  }

  override async chat(params: ChatParams): Promise<string> {
    await this.prepared(params.model);
    return withoutThinking(await super.chat(params));
  }

  /** Streamed and gathered: Node's fetch drops a non-streamed request with no headers after 300 s. */
  override async chatWithTools(params: ChatWithToolsParams): Promise<AssistantTurn> {
    for await (const event of this.chatWithToolsStream(params)) if (event.type === 'final') return event.turn;
    throw new Error('The local server ended the reply early.');
  }

  override async *chatWithToolsStream(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
    const sized = await this.budgeted(params);
    const key = `${this.baseUrl} ${params.model}`;
    if (!params.tools.length) {
      try {
        yield* super.chatWithToolsStream(sized);
      } catch (err) {
        throw lostConnection(err);
      }
      return;
    }
    const known = (await this.prepared(params.model)).model?.tools === false || withoutTools.has(key);
    if (!known) {
      let started = false;
      try {
        for await (const event of super.chatWithToolsStream(sized)) {
          // There is one server and no key to rotate, so the shared adapter's key messages would only mislead.
          if (event.type === 'status' && event.message.startsWith('Key #')) continue;
          if (event.type !== 'status' && event.type !== 'attempt') started = true;
          yield event;
        }
        return;
      } catch (err) {
        if (started || !isToolsRefusal(err)) throw lostConnection(err);
        withoutTools.add(key);
        yield { type: 'status', message: `The server refused native tool calls, so they are asked for as JSON. ${toolsFix(err)}` };
      }
    }
    // Asked for as JSON, the whole reply arrives at once: said first, so a watcher knows the wait is not a silent stream.
    yield { type: 'status', message: 'This server takes tool calls as JSON, so the reply comes all at once.' };
    const turn = await runToolShimTurn(params.messages, params.tools, (flattened) =>
      this.chat({ model: params.model, messages: flattened, maxTokens: sized.maxTokens, signal: params.signal }),
    );
    if (turn.text) yield { type: 'text_delta', delta: turn.text };
    yield { type: 'final', turn };
  }
}

export class LocalModelProvider implements Provider {
  id = 'local' as const;
  private ollama?: Provider;

  constructor(private readonly cfg: ProviderConfig) {}

  /** Only Ollama is remembered: a server that was not up yet answers "no" and must be asked again. */
  private async pick(): Promise<Provider> {
    if (this.ollama) return this.ollama;
    if (!(await isOllama(openAiBaseUrl(this.cfg.endpoint ?? ''), { apiKey: this.cfg.apiKey }))) return new CompatLocalProvider(this.cfg);
    return (this.ollama = new OllamaProvider(this.cfg));
  }

  async validate(model: string): Promise<ValidationResult> {
    return (await this.pick()).validate(model);
  }

  async chat(params: ChatParams): Promise<string> {
    return (await this.pick()).chat(params);
  }

  async chatWithTools(params: ChatWithToolsParams): Promise<AssistantTurn> {
    return (await this.pick()).chatWithTools!(params);
  }

  async *chatWithToolsStream(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
    yield* (await this.pick()).chatWithToolsStream!(params);
  }
}
