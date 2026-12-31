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
  ChatMessage,
  ChatParams,
  ChatWithToolsParams,
  ChatWithToolsStreamEvent,
  Provider,
  ProviderId,
  ValidationResult,
} from './types';
import { isProgressEvent } from './types';
import { isRotatableFailure, MODEL_UNAVAILABLE } from './keyPool';
import { NVIDIA_NIM_DEFAULT_MODEL } from './nvidia';
import { modelAcceptsImages } from './vision';
import { getProviderFastModel } from '../utils/provider-models';
import { processShared } from '@/lib/processShared';

export interface FallbackLink {
  provider: Provider;
  /** Model to use on this link for a given requested model. */
  mapModel: (model: string) => string;
}

const BREAKER_MS = 45_000;
/**
 * The longest a model is benched. Each failure in a row doubles the time out (45 s, 90 s, 3 min ... 15 min), and a call
 * that succeeds clears it: a helper model failing all evening (groq gpt-oss-120b answering 502) was tried again every
 * 45 s, each try a failed request before the call moved on (re-bench sys8).
 */
const BREAKER_MAX_MS = 15 * 60_000;
/**
 * until: when the primary is tried again. kind says what tripped it, which decides what the next turns use:
 * - stall: no data came, so the same model is likely to stall on the fallback too; use the fast model.
 * - unavailable: the gateway refused this model (retired, degraded upstream, no eligible upstream); use the
 *   rescue model, a gateway alias that routes to whatever upstream is healthy.
 * - other: the provider as a whole failed; the fallback gets the same model.
 */
type TripKind = 'stall' | 'unavailable' | 'other';
const breaker = processShared('fallback.breaker', () => new Map<string, { until: number; kind: TripKind; strikes: number }>());

export function resetFallbackBreakers(): void {
  breaker.clear();
}

export function isStall(err: unknown): boolean {
  return (err as { timedOut?: boolean })?.timedOut === true;
}

/**
 * The gateway refused this model rather than the request or the service: the model was retired, its upstream is
 * degraded ("DEGRADED function cannot be invoked"), or no upstream can serve it. Another model on the same gateway
 * can still answer. Measured 20 Dec 2026: the pinned default nvidia/nvidia/nemotron-3-ultra-550b-a55b answered
 * 400 upstream_request_rejected on every key, and direct NIM answered DEGRADED for the same model, so the old chain
 * (same model on FreeRouter, then the same model on NIM) failed every browser run.
 */
export function isModelUnavailable(err: unknown): boolean {
  if ((err as { name?: string })?.name === 'AbortError') return false;
  const status = (err as { status?: number })?.status;
  if (status === 404) return true;
  const message = err instanceof Error ? err.message : String(err);
  // A streamed refusal arrives inside a 200 stream as an error frame, which the provider raises as 502.
  return (
    (status === 400 || status === 422 || status === 502 || status === 503) &&
    MODEL_UNAVAILABLE.test(message)
  );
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
  /** Both legs spend the call's budget as they send requests, so the retry layer counts nothing extra for this chain. */
  get countsRequests(): boolean {
    return this.primary.provider.countsRequests === true && this.fallback.provider.countsRequests === true;
  }

  constructor(
    private readonly primary: FallbackLink,
    private readonly fallback: FallbackLink,
    private readonly onFallback?: (info: { from: ProviderId; to: ProviderId; reason: string }) => void,
    /** Cheaper, quicker model a stalled call degrades to (requested-model namespace of the primary). */
    private readonly fastModel?: string,
    /** Model to use on the primary when it refuses the requested one (see isModelUnavailable); null for none. */
    private readonly rescueModel?: (model: string) => string | null,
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

  private benchedAs(model: string): TripKind | null {
    const entry = breaker.get(this.breakerKey(model));
    return entry && entry.until > Date.now() ? entry.kind : null;
  }

  /** The rescue model for a refused model, when there is one and it is a different model. */
  private rescueFor(model: string): string | null {
    const rescue = this.rescueModel?.(model)?.trim();
    return rescue && rescue !== model ? rescue : null;
  }

  /** What to try after `model` failed (or is benched) this way: the fast model, the rescue model, or the same model. */
  private nextModel(kind: TripKind | null, model: string): string {
    if (kind === 'stall') return this.degradeTo(model) ?? model;
    if (kind === 'unavailable') return this.rescueFor(model) ?? model;
    return model;
  }

  /** The fast model, when this call is allowed to degrade to it (a different model from the requested one). */
  private degradeTo(model: string): string | null {
    const fast = this.fastModel?.trim();
    return fast && fast !== model ? fast : null;
  }

  private trip(err: unknown, model: string): { reason: string; kind: TripKind } {
    const kind: TripKind = isStall(err) ? 'stall' : isModelUnavailable(err) && this.rescueFor(model) ? 'unavailable' : 'other';
    const key = this.breakerKey(model);
    const previous = breaker.get(key);
    // Failures in a row: one long after the last time out ended starts the count again.
    const strikes = previous && Date.now() - previous.until < BREAKER_MAX_MS ? previous.strikes + 1 : 1;
    breaker.set(key, { until: Date.now() + Math.min(BREAKER_MS * 2 ** (strikes - 1), BREAKER_MAX_MS), kind, strikes });
    const reason = err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160);
    this.onFallback?.({ from: this.primary.provider.id, to: kind === 'unavailable' ? this.primary.provider.id : this.fallback.provider.id, reason });
    return { reason, kind };
  }

  /** The model answered on the primary: its count of failures in a row is cleared. */
  private recovered(model: string): void {
    breaker.delete(this.breakerKey(model));
  }

  /** A primary failure that a different model or the fallback provider could fix. */
  private recoverable(err: unknown, model: string): boolean {
    return isFallbackWorthy(err) || (isModelUnavailable(err) && this.rescueFor(model) !== null);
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
      return link.provider.chatWithTools(forLink(link, { ...params, model }, this.keepFor(link)));
    });
  }

  async *chatWithToolsStream(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
    let target = this.nextModel(this.benchedAs(params.model), params.model);
    if (!this.primaryOpen(params.model)) {
      let emitted = false;
      try {
        for await (const event of streamOf(this.primary, params, this.keepFor(this.primary))) {
          if (!isProgressEvent(event)) emitted = true;
          yield event;
        }
        this.recovered(params.model);
        return;
      } catch (err) {
        if (emitted || !this.recoverable(err, params.model)) throw err;
        const { reason, kind } = this.trip(err, params.model);
        target = this.nextModel(kind, params.model);
        yield {
          type: 'status',
          message:
            kind === 'stall' && target !== params.model
              ? `${params.model} stalled (${reason.slice(0, 60)}); continuing on the fast model.`
              : kind === 'unavailable'
                ? `${params.model} is unavailable upstream (${reason.slice(0, 80)}); continuing on ${target}.`
                : `${this.primary.provider.id} unavailable (${reason.slice(0, 80)}); continuing on ${this.fallback.provider.id}.`,
        };
      }
    }
    // A stalled model degrades to the fast model and a refused one to the rescue model: first on the primary, then on the fallback.
    if (target !== params.model) {
      const nextParams = { ...params, model: target };
      if (!this.primaryOpen(target)) {
        let emitted = false;
        try {
          for await (const event of streamOf(this.primary, nextParams, this.keepFor(this.primary))) {
            if (!isProgressEvent(event)) emitted = true;
            yield event;
          }
          this.recovered(target);
          return;
        } catch (err) {
          if (emitted || !isFallbackWorthy(err)) throw err;
          this.trip(err, target);
        }
      }
      yield* streamOf(this.fallback, nextParams);
      return;
    }
    yield* streamOf(this.fallback, params);
  }

  /** The primary leg keeps one request back for the fallback, so a primary outage cannot use up the count the fallback needs. */
  private keepFor(link: FallbackLink): number {
    return link === this.primary ? 1 : 0;
  }

  private async run<T>(model: string, fn: (link: FallbackLink, model: string) => Promise<T>): Promise<T> {
    let target = this.nextModel(this.benchedAs(model), model);
    if (!this.primaryOpen(model)) {
      try {
        const result = await fn(this.primary, model);
        this.recovered(model);
        return result;
      } catch (err) {
        if (!this.recoverable(err, model)) throw err;
        target = this.nextModel(this.trip(err, model).kind, model);
      }
    }
    if (target !== model && !this.primaryOpen(target)) {
      try {
        const result = await fn(this.primary, target);
        this.recovered(target);
        return result;
      } catch (err) {
        if (!isFallbackWorthy(err)) throw err;
        this.trip(err, target);
      }
    }
    return fn(this.fallback, target);
  }
}

/** The call for one link: its own model, and no pictures when that model cannot take them (it would reject the request). */
function forLink(link: FallbackLink, params: ChatWithToolsParams, keep = 0): ChatWithToolsParams {
  const withRoom = keep > 0 && params.budget ? { ...params, budget: params.budget.keepingBack(keep) } : params;
  return forLinkModel(link, withRoom);
}

function forLinkModel(link: FallbackLink, params: ChatWithToolsParams): ChatWithToolsParams {
  const model = link.mapModel(params.model);
  const hasPictures = (message: ChatMessage) => Boolean(message.images?.length) || Boolean(message.toolResults?.some((result) => result.images));
  if (modelAcceptsImages(link.provider.id, model) || !params.messages.some(hasPictures)) {
    return { ...params, model };
  }
  const messages = params.messages.map((message) => {
    if (!hasPictures(message)) return message;
    const { images: pictures, ...rest } = message;
    // Said in the message itself, so a stand-in model that cannot see tells the person instead of guessing.
    if (pictures?.length) rest.content = `${message.content}\n\n[${pictures.length === 1 ? 'A picture' : `${pictures.length} pictures`} came with this message, but you cannot see pictures. If the task needs ${pictures.length === 1 ? 'it' : 'them'}, say so and do not guess what ${pictures.length === 1 ? 'it shows' : 'they show'}.]`;
    return message.toolResults?.some((result) => result.images)
      ? { ...rest, toolResults: message.toolResults.map(({ images: _images, ...result }) => result) }
      : rest;
  });
  return { ...params, model, messages };
}

async function* streamOf(link: FallbackLink, params: ChatWithToolsParams, keep = 0): AsyncIterable<ChatWithToolsStreamEvent> {
  const mapped = forLink(link, params, keep);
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
