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
import { modelAcceptsImages } from './vision';
import { getProviderFastModel } from '../utils/provider-models';

export interface FallbackLink {
  provider: Provider;
  /** Model to use on this link for a given requested model. */
  mapModel: (model: string) => string;
}

const BREAKER_MS = 45_000;
// until: when the primary is tried again. stalled: the trip came from a stall (no data), so the
// same model is likely to stall on the fallback too and the next turns use the fast model.
const breaker = new Map<string, { until: number; stalled: boolean }>();

export function resetFallbackBreakers(): void {
  breaker.clear();
}

export function isStall(err: unknown): boolean {
  return (err as { timedOut?: boolean })?.timedOut === true;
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
    /** Cheaper, quicker model a stalled call degrades to (requested-model namespace of the primary). */
    private readonly fastModel?: string,
  ) {
    this.id = primary.provider.id;
  }

  // Keyed by provider and model: one model stalling upstream (common on FreeRouter) must not send
  // every other model on that provider to the fallback.
  private breakerKey(model: string): string {
    return `${this.primary.provider.id}:${model}`;
  }

  private primaryOpen(model: string): boolean {
    return (breaker.get(this.breakerKey(model))?.until ?? 0) > Date.now();
  }

  private stalledBefore(model: string): boolean {
    const entry = breaker.get(this.breakerKey(model));
    return !!entry && entry.until > Date.now() && entry.stalled;
  }

  /** The fast model, when this call is allowed to degrade to it (a different model from the requested one). */
  private degradeTo(model: string): string | null {
    const fast = this.fastModel?.trim();
    return fast && fast !== model ? fast : null;
  }

  private trip(err: unknown, model: string): string {
    breaker.set(this.breakerKey(model), { until: Date.now() + BREAKER_MS, stalled: isStall(err) });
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
    return this.run(params.model, (link, model) => link.provider.chat({ ...params, model: link.mapModel(model) }));
  }

  async chatWithTools(params: ChatWithToolsParams): Promise<AssistantTurn> {
    return this.run(params.model, (link, model) => {
      if (!link.provider.chatWithTools) throw new Error(`${link.provider.id} has no tool calling`);
      return link.provider.chatWithTools(forLink(link, { ...params, model }));
    });
  }

  async *chatWithToolsStream(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
    let stalled = this.stalledBefore(params.model);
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
        stalled = isStall(err);
        const fast = stalled ? this.degradeTo(params.model) : null;
        yield {
          type: 'status',
          message: fast
            ? `${params.model} stalled (${reason.slice(0, 60)}); continuing on the fast model.`
            : `${this.primary.provider.id} unavailable (${reason.slice(0, 80)}); continuing on ${this.fallback.provider.id}.`,
        };
      }
    }
    // A stalled model degrades to the fast model: first on the primary, then on the fallback.
    const fast = stalled ? this.degradeTo(params.model) : null;
    if (fast) {
      const fastParams = { ...params, model: fast };
      if (!this.primaryOpen(fast)) {
        let emitted = false;
        try {
          for await (const event of streamOf(this.primary, fastParams)) {
            if (event.type !== 'status') emitted = true;
            yield event;
          }
          return;
        } catch (err) {
          if (emitted || !isFallbackWorthy(err)) throw err;
          this.trip(err, fast);
        }
      }
      yield* streamOf(this.fallback, fastParams);
      return;
    }
    yield* streamOf(this.fallback, params);
  }

  private async run<T>(model: string, fn: (link: FallbackLink, model: string) => Promise<T>): Promise<T> {
    let target = model;
    if (!this.primaryOpen(model)) {
      try {
        return await fn(this.primary, model);
      } catch (err) {
        if (!isFallbackWorthy(err)) throw err;
        this.trip(err, model);
        if (isStall(err)) target = this.degradeTo(model) ?? model;
      }
    } else if (this.stalledBefore(model)) {
      target = this.degradeTo(model) ?? model;
    }
    if (target !== model && !this.primaryOpen(target)) {
      try {
        return await fn(this.primary, target);
      } catch (err) {
        if (!isFallbackWorthy(err)) throw err;
        this.trip(err, target);
      }
    }
    return fn(this.fallback, target);
  }
}

/** The call for one link: its own model, and no pictures when that model cannot take them (it would reject the request). */
function forLink(link: FallbackLink, params: ChatWithToolsParams): ChatWithToolsParams {
  const model = link.mapModel(params.model);
  if (modelAcceptsImages(link.provider.id, model) || !params.messages.some((message) => message.toolResults?.some((result) => result.images))) {
    return { ...params, model };
  }
  const messages = params.messages.map((message) =>
    message.toolResults?.some((result) => result.images)
      ? { ...message, toolResults: message.toolResults.map(({ images: _images, ...result }) => result) }
      : message,
  );
  return { ...params, model, messages };
}

async function* streamOf(link: FallbackLink, params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
  const mapped = forLink(link, params);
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
