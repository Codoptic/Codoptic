/**
 * Primary → fallback provider chain (FreeRouter first, direct NVIDIA NIM second).
 *
 * A primary failure that another provider could fix (all keys rate limited, gateway
 * 5xx, timeout, every key invalid, "no eligible upstream model") moves the call to the
 * fallback with a mapped model. A caller error (400 bad request, 404 unknown model) is
 * returned as is, because the fallback would reject the same request.
 *
 * A small circuit breaker skips the primary for a cool-down after it fails, so a run
 * does not pay the primary's timeout on every turn during an outage.
 */
import type {
  AssistantTurn,
  ChatParams,
  ChatWithToolsParams,
  ChatWithToolsStreamEvent,
  Provider,
  ProviderId,
  ValidationResult,
} from './types';
import { isRotatableFailure } from './keyPool';
import { NVIDIA_NIM_DEFAULT_MODEL } from './nvidia';
import { getProviderFastModel } from '../utils/provider-models';

export interface FallbackLink {
  provider: Provider;
  /** Model to use on this link for a given requested model. */
  mapModel: (model: string) => string;
}

const BREAKER_MS = 45_000;
const breaker = new Map<string, number>();

export function resetFallbackBreakers(): void {
  breaker.clear();
}

export function isFallbackWorthy(err: unknown): boolean {
  if ((err as { name?: string })?.name === 'AbortError') return false;
  const status = (err as { status?: number })?.status;
  const message = err instanceof Error ? err.message : String(err);
  if (status === 400 && /upstream_unavailable|no eligible upstream|model_unavailable/i.test(message)) return true;
  // A 404 from the gateway is a missing route (bad base URL) or a pinned model it no longer
  // serves; the fallback maps to its own model, so it can still answer.
  if (status === 404) return true;
  return isRotatableFailure(err);
}

export class FallbackProvider implements Provider {
  readonly id: ProviderId;
  constructor(
    private readonly primary: FallbackLink,
    private readonly fallback: FallbackLink,
    private readonly onFallback?: (info: { from: ProviderId; to: ProviderId; reason: string }) => void,
  ) {
    this.id = primary.provider.id;
  }

  // Keyed by provider and model: one model stalling upstream (common on FreeRouter) must not send
  // every other model on that provider to the fallback.
  private breakerKey(model: string): string {
    return `${this.primary.provider.id}:${model}`;
  }

  private primaryOpen(model: string): boolean {
    return (breaker.get(this.breakerKey(model)) ?? 0) > Date.now();
  }

  private trip(err: unknown, model: string): string {
    breaker.set(this.breakerKey(model), Date.now() + BREAKER_MS);
    const reason = err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160);
    this.onFallback?.({ from: this.primary.provider.id, to: this.fallback.provider.id, reason });
    return reason;
  }

  async validate(model: string): Promise<ValidationResult> {
    const result = await this.primary.provider.validate(this.primary.mapModel(model));
    if (result.ok) return result;
    const backup = await this.fallback.provider.validate(this.fallback.mapModel(model));
    return backup.ok
      ? { ok: true, error: `Primary failed (${result.error}); fallback ${this.fallback.provider.id} is healthy.` }
      : result;
  }

  async chat(params: ChatParams): Promise<string> {
    return this.run(params.model, (link) => link.provider.chat({ ...params, model: link.mapModel(params.model) }));
  }

  async chatWithTools(params: ChatWithToolsParams): Promise<AssistantTurn> {
    return this.run(params.model, (link) => {
      if (!link.provider.chatWithTools) throw new Error(`${link.provider.id} has no tool calling`);
      return link.provider.chatWithTools({ ...params, model: link.mapModel(params.model) });
    });
  }

  async *chatWithToolsStream(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
    if (!this.primaryOpen(params.model)) {
      let emitted = false;
      try {
        for await (const event of streamOf(this.primary, params)) {
          if (event.type !== 'status') emitted = true;
          yield event;
        }
        return;
      } catch (err) {
        if (emitted || !isFallbackWorthy(err)) throw err;
        const reason = this.trip(err, params.model);
        yield { type: 'status', message: `${this.primary.provider.id} unavailable (${reason.slice(0, 80)}); continuing on ${this.fallback.provider.id}.` };
      }
    }
    yield* streamOf(this.fallback, params);
  }

  private async run<T>(model: string, fn: (link: FallbackLink) => Promise<T>): Promise<T> {
    if (!this.primaryOpen(model)) {
      try {
        return await fn(this.primary);
      } catch (err) {
        if (!isFallbackWorthy(err)) throw err;
        this.trip(err, model);
      }
    }
    return fn(this.fallback);
  }
}

async function* streamOf(link: FallbackLink, params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
  const mapped = { ...params, model: link.mapModel(params.model) };
  if (link.provider.chatWithToolsStream) {
    yield* link.provider.chatWithToolsStream(mapped);
    return;
  }
  if (!link.provider.chatWithTools) throw new Error(`${link.provider.id} has no tool calling`);
  const turn = await link.provider.chatWithTools(mapped);
  if (turn.text) yield { type: 'text_delta', delta: turn.text };
  yield { type: 'final', turn };
}

/** Map a FreeRouter model id to the closest direct NVIDIA NIM model. */
export function freeRouterToNimModel(model: string, env: Record<string, string | undefined> = process.env): string {
  const fallbackDefault = env.NVIDIA_NIM_MODEL?.trim() || NVIDIA_NIM_DEFAULT_MODEL;
  const m = model.trim();
  // FreeRouter's fast tier (fr-fast, or the fast default) maps to NIM's fast model, not the 550B default.
  const frFast = getProviderFastModel('freerouter', '');
  if (m === 'fr-fast' || (frFast && m === frFast)) return env.NVIDIA_NIM_FAST_MODEL?.trim() || 'nvidia/nemotron-3.5-lightning-30b-a3b';
  if (m === 'fr-vision') return env.NVIDIA_NIM_VISION_MODEL?.trim() || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
  // FreeRouter namespaces NIM models as "nvidia/<upstream id>".
  if (m.startsWith('nvidia/') && m.split('/').length >= 3) return m.slice('nvidia/'.length);
  return fallbackDefault;
}
