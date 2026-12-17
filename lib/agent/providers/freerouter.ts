import type { ProviderConfig } from './types';
import { OpenAICompatibleProvider } from './openaiCompatibleProvider';

export const FREE_ROUTER_DEFAULT_BASE_URL = 'https://free-router-mauve.vercel.app/v1';

/** FreeRouter routing aliases, strongest-to-fastest. Concrete models come from /v1/models. */
export const FREE_ROUTER_ALIASES = ['fr-code', 'fr-quality', 'fr-auto', 'fr-fast', 'fr-vision'] as const;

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
      minOutputTokens: 1024,
    });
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
