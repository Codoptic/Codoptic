import type { AssistantTurn, ChatWithToolsParams, ChatWithToolsStreamEvent, ProviderConfig } from './types';
import { OpenAICompatibleProvider } from './openaiCompatibleProvider';
import { hasPictures, picturesAsText } from './picturesAsText';

export const FREE_ROUTER_DEFAULT_BASE_URL = 'https://free-router-mauve.vercel.app/v1';

/** FreeRouter routing aliases, strongest-to-fastest. Concrete models come from /v1/models. */
export const FREE_ROUTER_ALIASES = ['fr-code', 'fr-quality', 'fr-auto', 'fr-fast', 'fr-vision'] as const;

/**
 * Tried before a text alias, by exact id through FreeRouter. Nemotron 3 Ultra held this place until it left the gateway
 * (404 on every request, 24 Dec 2026). Writing two modules from their specs in one reply, three rounds each, graded by
 * the projects' hidden tests: DeepSeek V4.1 Flash 66 of 102, Laguna XS 2.1 50, and Nemotron 3.5 Super VL answered
 * one round of the three (18 of 34). It is served by TokenHarbor's free tier, which the user chose knowing that
 * prompts, and so their code, go there.
 */
export const FREE_ROUTER_PREFERRED_MODEL = 'tokenharbor/deepseek-v4.1-flash:free';
/**
 * The second rung: the model fr-code resolves to once its Gemini and NVIDIA Ultra rungs refuse, asked for by name. Through the alias a
 * reply took 18-47 s before its first token (FreeRouter tries the refusing rungs first); by name, 15-18 s whether the
 * prompt held 1,000 or 100,000 tokens (23 Dec 2026). It carries the run while TokenHarbor's allowance is spent.
 */
export const FREE_ROUTER_STEADY_MODEL = 'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b';
/**
 * The alias for requests that carry pictures. The gateway lists the steady model as unable to take them and answers 400
 * (25 Dec 2026), whatever its name says, while this alias read a test picture and called a tool about it.
 */
export const FREE_ROUTER_PICTURE_MODEL = 'fr-vision';
const TEXT_ALIASES = new Set(['fr-code', 'fr-quality', 'fr-auto']);

/**
 * The models to try for `model`, in order. FREE_ROUTER_MODEL_LADDER (comma-separated) replaces the preferred rungs.
 * A request that carries pictures goes to the picture alias first: neither the preferred nor the steady model takes them here.
 */
export function freeRouterModelLadder(model: string, env: Record<string, string | undefined> = process.env, pictures = false): string[] {
  if (pictures && (TEXT_ALIASES.has(model) || model === FREE_ROUTER_STEADY_MODEL)) return [FREE_ROUTER_PICTURE_MODEL, model];
  if (!TEXT_ALIASES.has(model)) return [model];
  const configured = env.FREE_ROUTER_MODEL_LADDER?.split(',').map((m) => m.trim()).filter(Boolean);
  return [...(configured?.length ? configured : [FREE_ROUTER_PREFERRED_MODEL, FREE_ROUTER_STEADY_MODEL]), model];
}

/**
 * FreeRouter: self-hosted OpenAI-compatible gateway over free-tier models (Google AI
 * Studio, NVIDIA NIM, OpenRouter, Mistral, Matilda, Groq). Keys rotate across
 * FREE_ROUTER_API_KEY and FREE_ROUTER_API_KEY_1..N with a per-key concurrency cap,
 * because the gateway rejects bursts on one key with 429.
 *
 * FreeRouter rejects unknown Chat Completions fields, so the body is limited to its
 * documented contract (model, messages, stream, stream_options, max_tokens, tools,
 * tool_choice, response_format, temperature, top_p, stop, reasoning_effort, user).
 */
export class FreeRouterProvider extends OpenAICompatibleProvider {
  id = 'freerouter' as const;
  // Its body allowlist (adaptBody) keeps prompt_cache_key, so the gateway takes it.
  protected override readonly acceptsPromptCacheKey = true;

  constructor(cfg: ProviderConfig) {
    super(cfg, FREE_ROUTER_DEFAULT_BASE_URL, {
      envBase: 'FREE_ROUTER_BASE_URL',
      poolId: 'freerouter',
      // fr-code routes to heavy models; a cold non-streamed turn took ~55 s in live probes.
      requestTimeoutMs: 280_000,
      // Counts data events only (keepalive comments do not reset it). Healthy streams send their
      // first event within seconds; fr-auto's internal failover took ~56s in live probes.
      streamIdleTimeoutMs: 120_000,
      // FreeRouter buffers a tool call until it is complete and sends only keepalives meanwhile: a 21k-token
      // create_files took 112 s (measured 2026-12-22), so a long write waits up to 8 minutes while keepalives flow.
      streamKeepaliveTimeoutMs: 480_000,
      // Healthy first replies take 5 to 15 s. File text never travels inside a tool call here, so two silent minutes are thinking.
      // Nemotron Super VL with its thinking on: no first word in 180 s on a module it wrote in 26 s without, passing 13 to 14 of
      // 15 hidden tests (26 Dec 2026). Four of four long runs lost their first two minutes finding that out.
      thinkingOffFirst: process.env.NEMOTRON_THINKING !== 'on',
      silentThinkingMs: 120_000,
      minOutputTokens: 1024,
      modelLadder: (model, pictures) => freeRouterModelLadder(model, process.env, pictures),
      rungFailover: true,
    });
  }

  /**
   * Pictures are read once by the picture alias and go on as text. Sent as they are, one screenshot moved every later turn of
   * the run to the small models behind that alias (live, 25 Dec 2026: gemini-3.5-flash-lite and an 8B Mistral), because the
   * picture stays in the conversation. When it cannot be read, the request goes to the picture alias with the picture in it.
   */
  private async readPictures(params: ChatWithToolsParams): Promise<ChatWithToolsParams> {
    if (freeRouterModelLadder(params.model, process.env, true)[0] !== FREE_ROUTER_PICTURE_MODEL || params.model === FREE_ROUTER_PICTURE_MODEL) return params;
    const messages = await picturesAsText(params.messages, async (message) =>
      (await super.chatWithTools({ model: FREE_ROUTER_PICTURE_MODEL, messages: [message], tools: [], maxTokens: 3_000, signal: params.signal })).text);
    return messages ? { ...params, messages } : params;
  }

  override async chatWithTools(params: ChatWithToolsParams): Promise<AssistantTurn> {
    return super.chatWithTools(hasPictures(params.messages) ? await this.readPictures(params) : params);
  }

  override async *chatWithToolsStream(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
    yield* super.chatWithToolsStream(hasPictures(params.messages) ? await this.readPictures(params) : params);
  }

  /**
   * FreeRouter maps reasoning_effort "minimal" to NVIDIA's enable_thinking: false for its Nemotron models (FreeRouter
   * d3b8099). Super VL spent 2,570 of 2,981 output tokens thinking before a short file, unstreamed, 40 s against 14 s.
   * A gateway older than that refuses "minimal" for the model, and the request goes again without it.
   */
  protected override thinkingSwitch(model: string): Record<string, unknown> | undefined {
    return /^nvidia\/.*nemotron/i.test(model) ? { reasoning_effort: 'minimal' } : undefined;
  }

  protected override adaptBody(body: Record<string, unknown>): Record<string, unknown> {
    const allowed = new Set([
      'model', 'messages', 'stream', 'stream_options', 'max_tokens', 'max_completion_tokens', 'temperature',
      'top_p', 'stop', 'tools', 'tool_choice', 'parallel_tool_calls', 'response_format', 'reasoning_effort',
      'user', 'prompt_cache_key', 'store',
    ]);
    return Object.fromEntries(Object.entries(body).filter(([key]) => allowed.has(key)));
  }
}
