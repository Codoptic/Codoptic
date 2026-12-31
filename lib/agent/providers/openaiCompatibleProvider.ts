import type {
  AssistantTurn,
  ChatParams,
  ChatWithToolsParams,
  ChatWithToolsStreamEvent,
  Provider,
  ProviderConfig,
  ProviderId,
  ToolStopReason,
  ValidationResult,
} from './types';
import { effortFieldsFor } from './effort';
import { isProgressEvent, type ChatMessage } from './types';
import { resolveMaxTokens } from './maxTokens';
import {
  buildOpenAIToolMessages,
  buildOpenAIToolSpecs,
  mapFinishReason,
  parseOpenAIToolResponse,
  safeParseJson,
  hasBrokenToolArguments, jsonProblem,
} from './openaiCompat';
import { makeRetryError } from './retry';
import { failureNeedsAnotherKey, type RetryBudget } from './requestBudget';
import { getKeyPool, isRotatableFailure, KeyPool, MODEL_BLOCK_MS, MODEL_UNAVAILABLE, retryAfterOf, withKeyRotation, type KeyLease, type PoolId } from './keyPool';
import { readSseData } from './sse';

/** Base addresses that sent a clean close with no end mark on two tries in a row, or on any try after that: they send no end mark. */
const unmarkedEndBases = new Set<string>();
/** Base addresses whose last reply closed cleanly with no end mark: the next try decides. */
const bareCloseBases = new Set<string>();

/** Test code only: forget which servers were seen to send no end mark. */
export function resetUnmarkedEndMemory(): void {
  unmarkedEndBases.clear();
  bareCloseBases.clear();
}

function normalizeUrl(value?: string): string {
  const trimmed = value?.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

export interface CompatProviderOptions {
  /** Env var that overrides the base URL. */
  envBase?: string;
  /** Rotating key pool for this provider. Without it, only cfg.apiKey is used. */
  poolId?: PoolId;
  /** Whole-request timeout for non-streamed calls. */
  requestTimeoutMs?: number;
  /** Abort a stream after this long with no bytes. */
  streamIdleTimeoutMs?: number;
  /**
   * Longest wait for data while the gateway still sends keepalive comments (default: streamIdleTimeoutMs, so
   * keepalives extend nothing). For a gateway that buffers tool calls until they are complete.
   */
  streamKeepaliveTimeoutMs?: number;
  /** Its first event means the model has started; keepalives before that prove nothing. */
  keepalivesCountOnceStarted?: boolean;
  /**
   * Longest silence from a model that may be thinking out of sight. After it the same model is asked again with thinking
   * off. Only for models with a thinking switch. Default: no such limit.
   */
  silentThinkingMs?: number;
  /** Models with a thinking switch are asked with it off from the first request. */
  thinkingOffFirst?: boolean;
  /**
   * Floor for max_tokens. Reasoning models (Nemotron, DeepSeek, gpt-oss behind
   * FreeRouter) spend output budget on hidden reasoning and return an empty answer with
   * finish_reason=length when the cap is small.
   */
  minOutputTokens?: number;
  /**
   * Models to try, in order, for a requested model. A model that every key answers 404 for (not served, or not
   * entitled on any of the configured accounts) moves the call to the next one. Default: the requested model only.
   */
  modelLadder?: (model: string, pictures: boolean) => string[];
  /**
   * Each key is a separate account with its own model entitlements (NVIDIA NIM), so a 404 for a model on one key
   * says nothing about the next: rotate, and skip that (key, model) pair for a while. Off for gateways such as
   * FreeRouter, where every key reaches the same account and a 404 is the same for all of them.
   */
  perKeyModelAccess?: boolean;
  /**
   * The ladder's rungs are models behind one gateway account (FreeRouter): a rung that is rate limited, failing or
   * stalled is the model's problem, not the key's, so the call steps down to the next rung at once (no key rotation,
   * no key benched) and the rung is skipped for a few minutes. Without it, every turn paid for the same exhausted
   * upstream again (fr-code: 7-12 s of failed Gemini hops per turn, measured 2026-12-22).
   */
  rungFailover?: boolean;
  /** Another route to the same model stands behind this one: busy keys are waited for briefly, and a stall is not repeated here. */
  hasBackupRoute?: boolean;
  /** When a visible reply counts as trickling. Only tests set it. */
  trickle?: { flowingMs: number; charsPerSecond: number; gapMs: number };
}

/** A failure that says the model is unavailable for now (quota, overload, outage, stall), not that the request is wrong. */
function isRungFailure(err: unknown): boolean {
  const e = err as { status?: number; name?: string } | undefined;
  if (!e || e.name === 'AbortError') return false;
  if ((e as { code?: string }).code === 'model_not_entitled') return false;
  const status = e.status;
  return status === undefined || status === 408 || status === 429 || status >= 500;
}

/** The call failed because no configured account can call this model, so a different model may still answer. */
export function isModelRefusal(err: unknown): boolean {
  const e = err as { status?: number; code?: string } | undefined;
  return e?.code === 'model_not_entitled' || e?.status === 404;
}

/** A 400 that names the thinking switch, or an unsupported capability or parameter, which it is when the switch was sent. */
export function isThinkingSwitchRefusal(err: unknown): boolean {
  const e = err as { status?: number; message?: string } | undefined;
  return e?.status === 400 && /unsupported_capability|unsupported_parameter|reasoning_effort|chat_template_kwargs|enable_thinking/i.test(e.message ?? '');
}

/** How long a rung the gateway answers 404 for is passed over, on the keys that refused it. */
export const MISSING_MODEL_BLOCK_MS = 60 * 60_000;
/** How long the last model on a gateway's ladder is skipped after a 404: long enough not to hammer it, short enough to try again. */
const LAST_RUNG_BLOCK_MS = 5_000;
/** How long a rate-limited rung is passed over when the gateway gives no Retry-After. */
const RUNG_RATE_LIMIT_MS = 60_000;
/** The longest a rung refused again and again is passed over: a daily quota resets at a fixed hour, not in a minute. */
const RUNG_RATE_LIMIT_MAX_MS = 30 * 60_000;

/** How long to wait for a free key when another route can take the request. */
const BACKED_UP_KEY_WAIT_MS = 4_000;

const DEFAULT_REQUEST_TIMEOUT_MS = 240_000;
const DEFAULT_STREAM_IDLE_MS = 150_000;
/** A request that failed after this long, with nothing sent, is not repeated on the next key of the same gateway. */
const SLOW_FAILURE_MS = 150_000;
/**
 * A reply that trickles. Of 122 long replies in the saved runs, 95% came at 28 tokens a second or more, and the four slowest at 2 to 5:
 * one took 648 s (29 Dec 2026). About 8 tokens a second is far from both. Only time in which data keeps coming counts, because a tool
 * call that is held back until it is whole looks like silence, and the idle limits judge that.
 */
const TRICKLE = { flowingMs: 60_000, charsPerSecond: 25, gapMs: 10_000 };

/**
 * Shared adapter for providers that speak OpenAI Chat Completions over HTTP
 * (FreeRouter, NVIDIA NIM, OpenRouter, Mistral, DeepSeek). Every call leases a key
 * from the provider's pool and rotates to the next key on 401/403/429/5xx.
 */
export abstract class OpenAICompatibleProvider implements Provider {
  abstract id: ProviderId;
  /** Every request this provider sends is charged to the model call's budget (see requestBudget.ts). */
  readonly countsRequests = true;
  protected readonly baseUrl: string;
  protected readonly pool: KeyPool;
  protected readonly options: CompatProviderOptions;
  /**
   * Whether this upstream takes prompt_cache_key. Other upstreams can reject a field they do not know, so the key is not
   * sent to them at all (the same request fails in one place and not in another otherwise).
   */
  protected readonly acceptsPromptCacheKey: boolean = false;

  constructor(cfg: ProviderConfig, defaultBase: string, optsOrEnvBase?: string | CompatProviderOptions) {
    this.options = typeof optsOrEnvBase === 'string' ? { envBase: optsOrEnvBase } : optsOrEnvBase ?? {};
    const override =
      normalizeUrl(cfg.endpoint) || (this.options.envBase ? normalizeUrl(process.env[this.options.envBase]) : '');
    this.baseUrl = override || defaultBase;
    this.pool = this.options.poolId
      ? getKeyPool(this.options.poolId, { explicitKey: cfg.apiKey })
      : new KeyPool(`single:${defaultBase}`, cfg.apiKey ? [cfg.apiKey] : [], { maxConcurrencyPerKey: 8 });
  }

  /** Subclasses can drop or rename body fields their upstream rejects. */
  protected adaptBody(body: Record<string, unknown>): Record<string, unknown> {
    return body;
  }

  protected outputTokens(requested?: number): number {
    const resolved = resolveMaxTokens({ provider: this.id, requested });
    return Math.max(resolved, this.options.minOutputTokens ?? 0);
  }

  /** The ladder for `model`, deduplicated, in the ladder's order; the requested model is kept (last, if the ladder leaves it out). */
  protected modelsFor(model: string, messages: ChatMessage[] = []): string[] {
    const pictures = messages.some((message) => message.images?.length || message.toolResults?.some((result) => result.images?.length));
    const ladder = this.options.modelLadder?.(model, pictures) ?? [model];
    const models = Array.from(new Set([...ladder, model].map((m) => m.trim()).filter(Boolean)));
    // With no model named the call still goes out, so the provider says what is wrong; an empty list called nothing.
    return models.length ? models : [model];
  }

  /** The model the key pool tracks per key (blocks and skips), when this provider tracks models at all. */
  private modelForPool(model: string): string | undefined {
    return this.options.perKeyModelAccess || this.options.rungFailover ? model : undefined;
  }

  /**
   * With rungFailover, a rate-limited, failing or stalled rung that is not the ladder's last becomes a refusal: the
   * ladder moves on at once, and the model is skipped on every key for a few minutes.
   */
  private asRungFailure(err: unknown, model: string, lastRung: boolean): unknown {
    if (!this.options.rungFailover) return err;
    if (lastRung) {
      // Nothing follows the last model, and a gateway also answers 404 while it has no upstream for a moment. The usual five
      // minutes of skipping refused every later turn without a call (31 Dec 2026: one 404 ended a whole deck run).
      // It says so in other words too, with a 503 or inside the stream: "No eligible upstream" (hard benchmark of 1 January 2027).
      const e = typeof err === 'object' && err !== null ? (err as { status?: number; message?: string; modelBlockMs?: number }) : undefined;
      if (e && (e.status === 404 || MODEL_UNAVAILABLE.test(e.message ?? ''))) e.modelBlockMs = Math.min(Math.max(retryAfterOf(err) ?? 0, LAST_RUNG_BLOCK_MS), MODEL_BLOCK_MS);
      return err;
    }
    if (!isRungFailure(err)) {
      // The keys of a rung gateway share one account, so a 404 for a model means the gateway does not have it. The key that
      // refused it skips the model for MISSING_MODEL_BLOCK_MS (the pool's default is 5 minutes, which re-asked it every few
      // minutes for the whole run). Other keys are still asked within this call, and the last rung is always tried.
      if (typeof err === 'object' && err !== null && (err as { status?: number }).status === 404) {
        (err as { modelBlockMs?: number }).modelBlockMs = MISSING_MODEL_BLOCK_MS;
      }
      return err;
    }
    // A rate limit is per minute (OpenRouter's free tier: two of three calls a minute later went through), so the rung
    // comes back after its Retry-After, or a minute. The 5-minute block sent 35 of sys15's turns to the weaker fallback.
    const limited = (err as { status?: number }).status === 429;
    // Each rate limit in a row doubles the time: OpenRouter's free tier allows 50 requests a day per account, and once all
    // were used (sys16) the gateway still said "Retry-After: 60", so every minute a turn spent up to 15 s being refused.
    const streak = limited ? this.pool.noteModelRateLimit(model) : 0;
    const firstBlock = Math.min(Math.max(retryAfterOf(err) ?? RUNG_RATE_LIMIT_MS, 15_000), 5 * 60_000);
    this.pool.blockModel(model, limited ? Math.min(firstBlock * 2 ** (streak - 1), RUNG_RATE_LIMIT_MAX_MS) : undefined);
    const reason = err instanceof Error ? err.message : String(err);
    return Object.assign(new Error(`${this.id} could not serve ${model} just now (${reason.slice(0, 160)}); skipping it for now.`), {
      status: 404,
      code: 'model_not_entitled',
      model,
      rungFailed: true,
      cause: err,
    });
  }

  /** Whether every key is known, for now, to be unable to call `model` (only tracked when the pool tracks models). */
  protected knownUnservable(model: string): boolean {
    const tracked = this.modelForPool(model);
    return tracked !== undefined && this.pool.size > 0 && this.pool.entitledSlots(tracked).length === 0;
  }

  /** Run `fn` per model on the ladder until one is not refused. */
  private async onLadder<T>(model: string, fn: (model: string, last: boolean) => Promise<T>, messages?: ChatMessage[]): Promise<T> {
    const models = this.modelsFor(model, messages);
    let lastError: unknown;
    for (const [i, candidate] of models.entries()) {
      if (i < models.length - 1 && this.knownUnservable(candidate)) continue;
      try {
        const result = await fn(candidate, i === models.length - 1);
        this.pool.clearModelRateLimit(candidate);
        return result;
      } catch (err) {
        lastError = err;
        if (i === models.length - 1 || !isModelRefusal(err)) throw err;
      }
    }
    throw lastError;
  }

  async validate(model: string): Promise<ValidationResult> {
    try {
      await this.chat({ model, messages: [{ role: 'user', content: 'Reply with the single word: ok' }], maxTokens: 64 });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: msg };
    }
  }

  async chat(params: ChatParams): Promise<string> {
    return this.onLadder(params.model, (model, last) => this.chatOnce({ ...params, model }, last));
  }

  private async chatOnce(params: ChatParams, lastRung = true): Promise<string> {
    const body: Record<string, unknown> = {
      model: params.model,
      messages: params.messages.map((m) => ({ role: m.role === 'tool' ? 'user' : m.role, content: m.content })),
    };
    if (params.maxTokens) body.max_tokens = Math.max(params.maxTokens, this.options.minOutputTokens ?? 0);
    if (params.jsonSchema) {
      body.response_format = {
        type: 'json_schema',
        json_schema: { name: 'output', schema: params.jsonSchema, strict: true },
      };
    }
    const json = (await this.postJson(body, params.signal, lastRung)) as {
      choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
    };
    return json.choices?.[0]?.message?.content ?? '';
  }

  async chatWithTools(params: ChatWithToolsParams): Promise<AssistantTurn> {
    return this.onLadder(params.model, async (model, last) => {
      const send = async () =>
        parseOpenAIToolResponse((await this.postJson(this.toolBody({ ...params, model }, false), params.signal, last, params.budget)) as Parameters<typeof parseOpenAIToolResponse>[0]);
      try {
        return await send();
      } catch (err) {
        if (!this.thinkingOffFields(params, model) || !isThinkingSwitchRefusal(err)) throw err;
        this.pool.noteThinkingSwitchRefused(model);
        return send();
      }
    }, params.messages);
  }

  async *chatWithToolsStream(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
    const models = this.modelsFor(params.model, params.messages);
    for (const [i, model] of models.entries()) {
      // A rung already refused on every key is passed over without a call or a status line: it was reported once, when
      // it failed (re-bench sys7: one 'cannot serve' line per turn for the whole run).
      if (i < models.length - 1 && this.knownUnservable(model)) continue;
      // The rungs after this one keep their requests: a refused rung must not use up the count the next one needs.
      // Only the later rungs that will be tried: the last one always is, the others unless already refused on every key.
      const laterRungs = models.slice(i + 1).filter((later, j, rest) => j === rest.length - 1 || !this.knownUnservable(later)).length;
      const rungBudget = params.budget?.keepingBack(laterRungs) ?? params.budget;
      try {
        try {
          yield* this.streamOnce({ ...params, model, budget: rungBudget }, i === models.length - 1);
        } catch (err) {
          if ((err as { silentThinking?: boolean }).silentThinking) {
            yield { type: 'status', message: `${model} sent nothing for ${Math.round((params.silentThinkingMs ?? this.options.silentThinkingMs!) / 1000)} s; asking it again without hidden thinking.` };
            params = { ...params, thinking: 'off' };
            yield* this.streamOnce({ ...params, model, budget: rungBudget }, i === models.length - 1);
            return;
          }
          // A model, or a gateway in front of it, that refuses the thinking switch is asked again without it, and not
          // sent the switch again in this process.
          if (!this.thinkingOffFields(params, model) || (err as { emitted?: boolean }).emitted || !isThinkingSwitchRefusal(err)) throw err;
          this.pool.noteThinkingSwitchRefused(model);
          yield* this.streamOnce({ ...params, model, thinking: undefined, budget: rungBudget }, i === models.length - 1);
        }
        return;
      } catch (err) {
        if (i === models.length - 1 || !isModelRefusal(err) || (err as { emitted?: boolean }).emitted) throw err;
        yield { type: 'status', message: `${this.id} cannot serve ${model} on any configured key; trying ${models[i + 1]}.` };
      }
    }
  }

  protected async *streamOnce(params: ChatWithToolsParams, lastRung = true): AsyncIterable<ChatWithToolsStreamEvent> {
    const body = this.toolBody(params, true);
    const model = this.modelForPool(params.model);
    const tried = new Set<number>();
    let lastError: unknown;
    // Upstream models stall at random (live probes: the same request stalled, then answered in 2s),
    // so a stream that timed out before sending anything gets one more try even with a single key.
    let stallRetries = this.options.hasBackupRoute ? 0 : 1;
    // Keys this attempt may try (see RetryBudget.keysForAttempt): all of them on the first attempt, one on a retry.
    let keysLeft = params.budget ? params.budget.keysForAttempt(this.pool.size) : Math.max(1, this.pool.size);
    while (tried.size < Math.max(1, this.pool.size) && keysLeft > 0) {
      let lease: KeyLease;
      try {
        lease = await this.acquire(params.signal, tried, model);
      } catch (err) {
        // Every remaining key was refused for this model: report the upstream answer, not the pool's.
        throw lastError && (err as { status?: number }).status === 404 ? lastError : err;
      }
      // One request per key tried. Spent before the fetch, so an empty count sends nothing and benches nothing.
      if (params.budget && !params.budget.take()) {
        lease.release();
        throw params.budget.spent();
      }
      tried.add(lease.slot);
      keysLeft -= 1;
      let emitted = false;
      const startedAt = Date.now();
      // re-bench after-a: four requests in a row ran to the gateway's 278 s limit with nothing sent, 20 of the run's 30 minutes.
      const silence = this.watchSilence(params);
      let servedBy: string | undefined;
      try {
        const res = await this.fetchWithKey(lease.key, body, silence.signal, true);
        // Given up only where another route or model can take the request.
        const trickle = this.options.hasBackupRoute || (this.options.rungFailover && !lastRung) ? this.options.trickle ?? TRICKLE : undefined;
        for await (const event of this.parseStream(res, silence.signal, (model) => { servedBy = model; }, trickle, params.asksAgain)) {
          silence.heard();
          if (!isProgressEvent(event)) emitted = true;
          // Before the final event: a caller that stops reading there still has the record.
          if (event.type === 'final') {
            yield { type: 'attempt', attempt: { provider: this.id, model: params.model, ...(servedBy && servedBy !== params.model ? { servedBy } : {}), outcome: 'answered', ms: Date.now() - startedAt } };
          }
          yield event;
        }
        lease.release();
        return;
      } catch (rawErr) {
        params.budget?.noteFailure(rawErr);
        silence.heard();
        const silent = silence.fired() && !params.signal?.aborted;
        const err = silent
          ? Object.assign(new Error(`${params.model} sent nothing for ${params.silentThinkingMs ?? this.options.silentThinkingMs} ms`), { status: 504, timedOut: true, silentThinking: true })
          : emitted ? rawErr : this.asRungFailure(rawErr, params.model, lastRung);
        // A call the caller cancelled (or the race abandoned) says nothing about the key or the model.
        lease.release(silent || params.signal?.aborted ? undefined : { error: err });
        lastError = err;
        if (!params.signal?.aborted) {
          const status = (err as { status?: number })?.status;
          yield { type: 'attempt', attempt: { provider: this.id, model: params.model, outcome: (err as { timedOut?: boolean })?.timedOut ? 'stalled' : 'failed', ms: Date.now() - startedAt, ...(status ? { status } : {}), reason: shortError(err), ...(silent ? { thinkingOff: true } : {}) } };
        }
        if (silent) throw err;
        // Once text or tool deltas reached the caller, a retry would splice two answers.
        if (emitted) {
          if (err && typeof err === 'object') (err as { emitted?: boolean }).emitted = true;
          // The turn is asked again: by then this model is passed over for the next one.
          if ((err as { trickled?: boolean }).trickled && !this.options.hasBackupRoute && !lastRung) this.pool.blockModel(params.model);
          throw err;
        }
        if (!isRotatableFailure(err, { model })) throw err;
        // A loop-owned step sends one request per key only for a failure another key can help with. For a server fault the
        // round ends here; the loop waits at least until the soonest key is ready, and its next try takes that key.
        if (params.budget?.isLoopOwned() && !failureNeedsAnotherKey(err)) {
          const rest = this.pool.soonestReadyMs(model);
          const stated = (err as { retryAfterMs?: number }).retryAfterMs ?? 0;
          if (rest > stated) (err as { retryAfterMs?: number }).retryAfterMs = rest;
          throw err;
        }
        // A gateway whose keys reach the same models answers the next key as slowly: let the caller fall back.
        if (this.options.rungFailover && Date.now() - startedAt > SLOW_FAILURE_MS) throw err;
        if ((err as { timedOut?: boolean }).timedOut) {
          // A stall is the model's, not the key's: rotating through every key waited the full idle
          // limit per key (~14 minutes for one turn in live probes). Retry once, on another key when
          // there is one, then let the caller fall back.
          if (stallRetries <= 0) throw err;
          stallRetries -= 1;
          keysLeft = Math.max(keysLeft, 1);
          if (tried.size >= this.pool.size) tried.delete(lease.slot);
          yield { type: 'status', message: `${this.id} stalled (${shortError(err)}); retrying once.` };
          continue;
        }
        const label = lease.name ?? `Key #${lease.slot}`;
        yield {
          type: 'status',
          message:
            (err as { status?: number }).status === 401
              ? `${label} was rejected as invalid (${shortError(err)}); it is skipped from now on, so replace or remove it. Trying the next key.`
              : (err as { status?: number }).status === 404
                ? `${label} cannot call ${params.model}; trying the next key.`
                : `${label} failed (${shortError(err)}); rotating.`,
        };
      } finally {
        // A reader that stops halfway (a reply that only repeats itself) ends this without an error or an end, and a key
        // counted as busy for ever holds up every later request. Releasing twice counts once.
        silence.heard();
        lease.release();
      }
    }
    throw lastError;
  }

  /* ------------------------------------------------------------ internals */

  /**
   * A server that never sends a finish_reason or [DONE] closes every reply cleanly. A reply that holds text or complete tool
   * calls is taken as finished when the same happens on the next try from this base address, and the base is remembered as
   * one that sends no end mark. A cut-off tool call is never taken.
   */
  private acceptsUnmarkedEnd(text: string, calls: Array<{ name: string; argumentsText: string }>): boolean {
    if (hasBrokenToolArguments(calls)) return false;
    const hasContent = text.length > 0 || calls.length > 0;
    if (!hasContent) return false;
    const base = this.baseUrl;
    if (unmarkedEndBases.has(base)) return true;
    if (bareCloseBases.has(base)) {
      bareCloseBases.delete(base);
      unmarkedEndBases.add(base);
      return true;
    }
    bareCloseBases.add(base);
    return false;
  }

  /**
   * The request fields that turn thinking off for `model`, or undefined when there is no known switch (the default) or
   * the caller did not ask. Subclasses name their switch.
   */
  protected thinkingSwitch(_model: string): Record<string, unknown> | undefined {
    return undefined;
  }

  /** The effort fields (effort.ts). Off sends this model's own switch first; a turn that is thinking off sends no level. */
  private effortFields(params: ChatWithToolsParams): Record<string, unknown> | undefined {
    const ownSwitch = params.effort === 'off' ? this.thinkingSwitch(params.model) : undefined;
    return ownSwitch ?? effortFieldsFor(this.id, params.model, { effort: params.effort, thinkingOff: params.thinking === 'off' });
  }

  private thinkingOffFields(params: ChatWithToolsParams, model = params.model): Record<string, unknown> | undefined {
    if (params.thinking === 'on' || (params.thinking !== 'off' && !this.options.thinkingOffFirst) || this.pool.refusedThinkingSwitch(model)) return undefined;
    return this.thinkingSwitch(model);
  }

  /** Aborts a request whose model may be thinking out of sight once it has been silent too long. `heard` ends the watch. */
  private watchSilence(params: ChatWithToolsParams): { signal: AbortSignal | undefined; heard: () => void; fired: () => boolean } {
    const limit = params.silentThinkingMs ?? this.options.silentThinkingMs;
    const mayThink = params.thinking === 'on' ? !this.options.thinkingOffFirst || params.silentThinkingMs : params.thinking !== 'off' && !this.options.thinkingOffFirst;
    const canSwitch = mayThink && !this.pool.refusedThinkingSwitch(params.model) && this.thinkingSwitch(params.model);
    if (!limit || !canSwitch) return { signal: params.signal, heard: () => {}, fired: () => false };
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), limit);
    return {
      signal: params.signal ? AbortSignal.any([params.signal, abort.signal]) : abort.signal,
      heard: () => clearTimeout(timer),
      fired: () => abort.signal.aborted,
    };
  }

  /** The fields that make `model` go on from a last assistant message instead of answering it. Undefined where that is not known to work. */
  protected beginSwitch(_model: string): Record<string, unknown> | undefined {
    return undefined;
  }

  private toolBody(params: ChatWithToolsParams, stream: boolean): Record<string, unknown> {
    const begun = params.begin && !params.tools.length ? this.beginSwitch(params.model) : undefined;
    const body: Record<string, unknown> = {
      model: params.model,
      messages: [...buildOpenAIToolMessages(params.messages), ...(begun ? [{ role: 'assistant', content: params.begin }] : [])],
      max_tokens: this.outputTokens(params.maxTokens),
      ...begun,
      ...this.thinkingOffFields(params),
      ...this.effortFields(params),
    };
    if (stream) {
      body.stream = true;
      body.stream_options = { include_usage: true };
    }
    if (params.tools.length) {
      body.tools = buildOpenAIToolSpecs(params.tools);
      body.tool_choice =
        params.toolChoice === 'required' ? 'required' : params.toolChoice === 'none' ? 'none' : 'auto';
    }
    if (params.promptCacheKey && this.acceptsPromptCacheKey) body.prompt_cache_key = params.promptCacheKey;
    return body;
  }

  private async acquire(signal: AbortSignal | undefined, exclude: Set<number>, model?: string): Promise<KeyLease> {
    if (!this.pool.size) {
      const err = new Error(`No API key configured for ${this.id}.`) as Error & { status: number };
      err.status = 401;
      throw err;
    }
    return this.pool.acquire({ signal, exclude, model, ...(this.options.hasBackupRoute ? { maxWaitMs: BACKED_UP_KEY_WAIT_MS } : {}) });
  }

  protected async postJson(body: Record<string, unknown>, signal?: AbortSignal, lastRung = true, budget?: RetryBudget): Promise<unknown> {
    if (!this.pool.size) {
      const err = new Error(`No API key configured for ${this.id}.`) as Error & { status: number };
      err.status = 401;
      throw err;
    }
    return withKeyRotation(
      this.pool,
      async (key) => {
        if (budget && !budget.take()) throw budget.spent();
        try {
          const res = await this.fetchWithKey(key, body, signal, false);
          return await res.json();
        } catch (err) {
          budget?.noteFailure(err);
          throw typeof body.model === 'string' ? this.asRungFailure(err, body.model, lastRung) : err;
        }
      },
      {
        signal,
        model: typeof body.model === 'string' ? this.modelForPool(body.model) : undefined,
        ...(this.options.hasBackupRoute ? { maxWaitMs: BACKED_UP_KEY_WAIT_MS } : {}),
        ...(budget ? { maxKeys: budget.keysForAttempt(this.pool.size) } : {}),
      },
    );
  }

  private async fetchWithKey(key: string, body: Record<string, unknown>, signal: AbortSignal | undefined, stream: boolean): Promise<Response> {
    // Non-streamed calls get a whole-request timeout. A streamed call gets the stream's no-bytes limit
    // until the response headers arrive (the body then has its own idle timeout): without it, a
    // gateway that held the connection open before sending headers hung the run indefinitely.
    let headerTimer: ReturnType<typeof setTimeout> | undefined;
    let timeout: AbortSignal;
    if (stream) {
      const headerAbort = new AbortController();
      headerTimer = setTimeout(() => headerAbort.abort(), this.options.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_MS);
      timeout = headerAbort.signal;
    } else {
      timeout = AbortSignal.timeout(this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    }
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Accept: stream ? 'text/event-stream' : 'application/json',
        },
        body: JSON.stringify(this.adaptBody(body)),
        signal: combined,
      });
    } catch (err) {
      // A timeout is a provider stall, not a user cancel: keep it rotatable.
      if (timeout.aborted && !signal?.aborted) {
        const e = new Error(stream ? `${this.id} sent no response headers in time` : `${this.id} request timed out`) as Error & { status: number; timedOut: boolean };
        e.status = 504;
        e.timedOut = true;
        throw e;
      }
      throw err;
    } finally {
      clearTimeout(headerTimer);
    }
    if (!res.ok) throw await makeRetryError(res);
    return res;
  }

  private async *parseStream(res: Response, signal?: AbortSignal, onServedBy?: (model: string) => void, trickle?: CompatProviderOptions['trickle'], asksAgain = false): AsyncGenerator<ChatWithToolsStreamEvent> {
    if (!res.body) throw new Error(`${this.id} returned an empty stream body`);
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('event-stream')) {
      // Some gateways answer a stream request with plain JSON; accept it.
      const turn = parseOpenAIToolResponse((await res.json()) as Parameters<typeof parseOpenAIToolResponse>[0]);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
      return;
    }
    let text = '';
    let stopReason: ToolStopReason = 'end_turn';
    let usage: AssistantTurn['usage'];
    let reasoningChars = 0;
    // A reply ends with a finish_reason or [DONE]. A connection that closes before either was cut off, not finished.
    let sawFinish = false;
    let sawDone = false;
    const toolParts = new Map<number, { id: string; name: string; argumentsText: string }>();
    let flowingMs = 0;
    let flowingChars = 0;
    let lastPieceAt = 0;
    const pieceCame = (chars: number) => {
      if (!trickle || !chars || (!asksAgain && (text || toolParts.size))) return;
      const now = Date.now();
      const gap = lastPieceAt ? now - lastPieceAt : Infinity;
      lastPieceAt = now;
      if (gap > trickle.gapMs) {
        flowingMs = 0;
        flowingChars = 0;
        return;
      }
      flowingMs += gap;
      flowingChars += chars;
      if (flowingMs < trickle.flowingMs) return;
      const rate = flowingChars / (flowingMs / 1000);
      flowingMs = 0;
      flowingChars = 0;
      if (rate < trickle.charsPerSecond) throw Object.assign(new Error(`${this.id} was sending only ${Math.round(rate)} characters a second`), { status: 504, timedOut: true, trickled: true });
    };

    const sse = readSseData(res.body, {
      idleTimeoutMs: this.options.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_MS,
      keepalivesCountOnceStarted: this.options.keepalivesCountOnceStarted,
      keepaliveTimeoutMs: this.options.streamKeepaliveTimeoutMs,
      onDone: () => {
        sawDone = true;
      },
    });
    for await (const data of sse) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      let chunk: StreamChunk;
      try {
        chunk = JSON.parse(data) as StreamChunk;
      } catch {
        continue;
      }
      if (chunk.error) {
        // Keep a string code ("upstream_request_rejected"): it says the gateway refused this model, which the fallback chain acts on.
        const code = typeof chunk.error.code === 'string' && chunk.error.code ? ` (${chunk.error.code})` : '';
        const err = new Error(`${this.id} stream error: ${chunk.error.message ?? JSON.stringify(chunk.error)}${code}`) as Error & { status?: number };
        // A gateway's rate-limit code is a 429, so it is waited out and retried as one, not taken for a bad gateway.
        err.status = typeof chunk.error.code === 'number' ? chunk.error.code : /rate_limit|too_many_requests/i.test(String(chunk.error.code ?? '')) ? 429 : 502;
        throw err;
      }
      if (chunk.usage) {
        usage = {
          promptTokens: chunk.usage.prompt_tokens,
          completionTokens: chunk.usage.completion_tokens,
          totalTokens: chunk.usage.total_tokens,
          cachedTokens: (chunk.usage as { prompt_tokens_details?: { cached_tokens?: number } }).prompt_tokens_details?.cached_tokens,
        };
      }
      if (chunk.model) onServedBy?.(chunk.model);
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      pieceCame((typeof reasoning === 'string' ? reasoning.length : 0) + (typeof delta.content === 'string' ? delta.content.length : 0) + (delta.tool_calls ?? []).reduce((sum, call) => sum + (call.function?.arguments?.length ?? 0), 0));
      if (typeof reasoning === 'string' && reasoning) {
        reasoningChars += reasoning.length;
        yield { type: 'reasoning_delta', delta: reasoning };
      }
      if (typeof delta.content === 'string' && delta.content) {
        text += delta.content;
        yield { type: 'text_delta', delta: delta.content };
      }
      for (const call of delta.tool_calls ?? []) {
        // Google's OpenAI shim can omit the tool index; fall back to the id, then to 0.
        const index = typeof call.index === 'number' ? call.index : indexForId(toolParts, call.id);
        const current = toolParts.get(index) ?? { id: call.id ?? `call_${index}`, name: '', argumentsText: '' };
        if (call.id) current.id = call.id;
        if (call.function?.name) current.name = call.function.name;
        if (call.function?.arguments) current.argumentsText += call.function.arguments;
        toolParts.set(index, current);
        yield {
          type: 'tool_call_delta',
          toolCallId: current.id,
          name: current.name || undefined,
          inputDelta: call.function?.arguments,
        };
      }
      if (choice.finish_reason) {
        stopReason = mapFinishReason(choice.finish_reason);
        sawFinish = true;
      }
    }

    // A connection that closed before a finish_reason or [DONE] was dropped, not an output limit. Its words may be a
    // fragment, so it is raised as a dropped connection and retried like a reset. A provider that sends [DONE] without a
    // finish_reason is not affected.
    if (!sawFinish && !sawDone && !this.acceptsUnmarkedEnd(text, Array.from(toolParts.values()))) {
      throw Object.assign(new Error('The connection closed before the reply finished.'), { code: 'UND_ERR_SOCKET', dropped: true });
    }
    // A reply with its end mark breaks any run of unmarked closes from this base: a server that drops now and then is not one that sends none.
    if (sawFinish || sawDone) bareCloseBases.delete(this.baseUrl);

    // Arguments that do not parse are either cut off or badly written. A reply the provider finished, whose arguments end
    // with their closing brace, was written that way (an unescaped quote, say): calling it cut off told the model to make
    // smaller calls, and it sent the same broken quote again.
    const finished = sawFinish && stopReason !== 'max_tokens';
    const written = (call: { argumentsText: string }) => finished && call.argumentsText.trimEnd().endsWith('}');
    const toolCalls = Array.from(toolParts.entries())
      .sort((a, b) => a[0] - b[0])
      .filter(([, call]) => call.name)
      .map(([, call]) => ({
        id: call.id,
        name: call.name,
        input: safeParseJson(call.argumentsText),
        ...(hasBrokenToolArguments([call])
          ? written(call) ? { invalidArguments: jsonProblem(call.argumentsText) } : { partialArguments: call.argumentsText }
          : {}),
      }));
    // A turn cut off at the output limit stays max_tokens even with (partial) tool calls, so the
    // loop never executes half-written arguments.
    // A dropped connection leaves half-written JSON arguments: treat the turn as truncated too.
    if (hasBrokenToolArguments(Array.from(toolParts.values()).filter((call) => !written(call)))) stopReason = 'max_tokens';
    if (toolCalls.length && stopReason !== 'max_tokens') stopReason = 'tool_use';
    if (!text && !toolCalls.length && stopReason === 'max_tokens' && reasoningChars > 0) {
      yield { type: 'status', message: 'The model used its whole output budget on reasoning; raise max tokens.' };
    }
    yield { type: 'final', turn: { text, toolCalls, stopReason, usage } };
  }
}

interface StreamChunk {
  model?: string;
  error?: { message?: string; code?: number | string };
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  choices?: Array<{
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
    };
  }>;
}

function indexForId(parts: Map<number, { id: string }>, id: string | undefined): number {
  if (id) {
    for (const [index, part] of parts) if (part.id === id) return index;
    return parts.size;
  }
  return parts.size ? Math.max(...parts.keys()) : 0;
}

function shortError(err: unknown): string {
  const status = (err as { status?: number })?.status;
  const message = err instanceof Error ? err.message : String(err);
  return status ? `HTTP ${status}` : message.slice(0, 60);
}
