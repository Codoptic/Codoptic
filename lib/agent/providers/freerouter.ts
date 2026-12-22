import type { ProviderConfig } from './types';
import { OpenAICompatibleProvider } from './openaiCompatibleProvider';

export const FREE_ROUTER_DEFAULT_BASE_URL = 'https://free-router-mauve.vercel.app/v1';

/** FreeRouter routing aliases, strongest-to-fastest. Concrete models come from /v1/models. */
export const FREE_ROUTER_ALIASES = ['fr-code', 'fr-quality', 'fr-auto', 'fr-fast', 'fr-vision'] as const;

/**
 * Tried before a text alias, by exact id through FreeRouter. Nemotron 3 Ultra is Prophet's primary model. FreeRouter's
 * direct NVIDIA route for it answers 429 "No eligible upstream model" on every key (22 Dec 2026), so fr-code served
 * Nemotron 3.5 Super VL 120B instead (its x-freerouter-resolved-model header), taking 7-27 s even for "Say ok".
 * Through OpenRouter's free route the same Ultra model answered a 200k-character prompt in 15 s where fr-code took
 * 28 s, and streamed a whole create_files call in 15 s. OpenRouter's free tier is rate-limited, so the alias stays
 * as the last rung, with its own fallback chain, and a rung that answers 429 is passed over for a while.
 */
export const FREE_ROUTER_PREFERRED_MODEL = 'openrouter/nvidia/nemotron-3-ultra-550b-a55b:free';
/**
 * The model fr-code resolves to once its Gemini and NVIDIA Ultra rungs refuse, asked for by name. Through the alias a
 * reply took 18-47 s before its first token (FreeRouter tries the refusing rungs first); by name, 15-18 s whether the
 * prompt held 1,000 or 100,000 tokens (23 Dec 2026). It carries the run while OpenRouter's daily free quota (50 requests
 * per account) is spent.
 */
export const FREE_ROUTER_STEADY_MODEL = 'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b';
const TEXT_ALIASES = new Set(['fr-code', 'fr-quality', 'fr-auto']);

/** The models to try for `model`, in order. FREE_ROUTER_MODEL_LADDER (comma-separated) replaces the preferred rungs. */
export function freeRouterModelLadder(model: string, env: Record<string, string | undefined> = process.env): string[] {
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
      minOutputTokens: 1024,
      modelLadder: (model) => freeRouterModelLadder(model),
      rungFailover: true,
    });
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
