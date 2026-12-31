import { setTimeout as delay } from 'node:timers/promises';
import type { AssistantTurn, ChatWithToolsParams, ChatWithToolsStreamEvent, ProviderConfig } from './types';
import { OpenAICompatibleProvider } from './openaiCompatibleProvider';
import { NvidiaProvider } from './nvidia';
import { foldOldMessages } from './foldOldMessages';
import { isBudgetSpent, type RetryBudget } from './requestBudget';
import { codopticEnv, collectPoolKeys, POOL_PREFIXES } from './keyPool';
import { processShared } from '@/lib/processShared';
import { hasPictures, picturesAsText } from './picturesAsText';
import { raceFirstAnswer } from './raceStreams';

/**
 * Silence from NVIDIA's direct route before the same model is also asked through the gateway. Measured 27 Dec 2026 on the local
 * FreeRouter: direct NIM answered in 0.8 to 2.3 s on a short prompt and 6 to 11 s on a 4,000-token context, so 20 s is past any
 * healthy start. FREE_ROUTER_HEDGE_MS overrides it.
 */
const HEDGE_MS_DEFAULT = 20_000;
function hedgeMs(): number {
  const raw = codopticEnv().FREE_ROUTER_HEDGE_MS?.trim();
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) && value >= 0 ? value : HEDGE_MS_DEFAULT;
}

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
/** The gateway answers 400 to a request with more messages than this. */
const MOST_MESSAGES = 500;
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

/** After NVIDIA fails to answer for a model, how long its requests go straight to the gateway. */
const DIRECT_REST_MS = 60_000;
/** A full model has room again within seconds, and a turn by a much weaker model costs more than the wait. */
const FULL_ROUNDS = 5;
const FULL_WAIT_MS = 4_000;
const directRest = processShared('freerouter.directRest', () => new Map<string, number>());

export function resetDirectRoute(): void {
  directRest.clear();
}

/** NVIDIA's own id for a gateway model it hosts ("nvidia/<owner>/<model>"), or undefined for any other. */
function nvidiaIdOf(model: string): string | undefined {
  return /^nvidia\/[^/]+\/.+$/.test(model) ? model.slice('nvidia/'.length) : undefined;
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
    const env = codopticEnv();
    const off = [env.FREE_ROUTER_NVIDIA_DIRECT, env.CODOPTIC_NIM_FALLBACK].some((value) => /^(0|false|off|no)$/i.test(value ?? ''));
    if (!off && collectPoolKeys(POOL_PREFIXES.nvidia, env).length) {
      this.nvidia = new NvidiaProvider({ apiKey: '' }, { exact: true });
    }
  }

  /**
   * NVIDIA's models are asked at NVIDIA first, with the app's own NVIDIA keys, and through the gateway when that fails (the
   * user's choice, 26 Dec 2026). The same model began its reply in about 1 s there and 4 to 7 s through the gateway, and a
   * run has about 90 replies.
   */
  private readonly nvidia?: NvidiaProvider;

  private directIdOf(model: unknown): string | undefined {
    const id = typeof model === 'string' ? nvidiaIdOf(model) : undefined;
    return this.nvidia && id && (directRest.get(id) ?? 0) <= Date.now() ? id : undefined;
  }

  /** Rests the direct route after a failure. Busy keys (many writers at once) and a full model pass in seconds, so then it is not rested. */
  private restDirect(id: string, err: unknown): boolean {
    if ((err as { status?: number } | undefined)?.status === 429) return false;
    directRest.set(id, Date.now() + DIRECT_REST_MS);
    return true;
  }

  /**
   * A model is passed over only when neither route can serve it. The gateway refused Nemotron once while NVIDIA was full for a few
   * seconds, and that set the model aside for five minutes on both: 19 turns of a run, two of which took over false findings, went to
   * Gemini Flash-Lite while NVIDIA was answering (28 Dec 2026).
   */
  protected override knownUnservable(model: string): boolean {
    return !this.directIdOf(model) && super.knownUnservable(model);
  }

  /** How often NVIDIA is asked before the next route. More than once only when the gateway is known not to serve the model now. */
  private directRounds(model: string): number {
    return super.knownUnservable(model) ? FULL_ROUNDS : 1;
  }

  /**
   * NVIDIA first. If NVIDIA has sent nothing but progress after HEDGE_MS, the same model is asked through the gateway as well,
   * and whichever answers first is kept (the other is aborted and its events are dropped). A direct failure before any answer
   * goes straight to the gateway, as before.
   */
  protected override async *streamOnce(params: ChatWithToolsParams, lastRung = true): AsyncIterable<ChatWithToolsStreamEvent> {
    const id = this.directIdOf(params.model);
    if (!id) {
      yield* super.streamOnce(params, lastRung);
      return;
    }
    yield* raceFirstAnswer(
      [
        { open: (signal) => this.directStream(params, id, signal) },
        { open: (signal) => super.streamOnce({ ...params, signal }, lastRung) },
      ],
      {
        hedgeAfterMs: hedgeMs(),
        signal: params.signal,
        hedgeNote: `${id} has not answered in ${Math.round(hedgeMs() / 1000)} s; asking through FreeRouter as well.`,
      },
    );
  }

  /** NVIDIA's direct stream for one model, with the 429 waits and the rest after a failure (the caller falls back). */
  private async *directStream(params: ChatWithToolsParams, id: string, signal: AbortSignal): AsyncGenerator<ChatWithToolsStreamEvent> {
    for (let left = this.directRounds(params.model); left > 0; left -= 1) {
      try {
        yield* this.nvidia!.chatWithToolsStream({ ...params, model: id, signal });
        return;
      } catch (err) {
        // A route that lost the race, a stopped run and text already shown are never retried here.
        if (signal.aborted || params.signal?.aborted) throw err;
        if ((err as { emitted?: boolean }).emitted) {
          // Cut because it trickled: the turn is asked again, and then through the gateway.
          if ((err as { trickled?: boolean }).trickled) this.restDirect(id, err);
          throw err;
        }
        if (left > 1 && (err as { status?: number }).status === 429) {
          await delay(FULL_WAIT_MS, undefined, { signal });
          continue;
        }
        yield { type: 'status', message: this.restDirect(id, err) ? `NVIDIA did not answer for ${id}; asking through FreeRouter.` : `NVIDIA's keys are busy; asking for ${id} through FreeRouter this once.` };
        throw err;
      }
    }
  }

  protected override async postJson(body: Record<string, unknown>, signal?: AbortSignal, lastRung = true, budget?: RetryBudget): Promise<unknown> {
    const id = this.directIdOf(body.model);
    for (let left = id ? this.directRounds(String(body.model)) : 0; id && left > 0; left -= 1) {
      try {
        return await this.nvidia!.completeJson({ ...body, model: id }, signal, budget);
      } catch (err) {
        if (signal?.aborted || isBudgetSpent(err)) throw err;
        if (left > 1 && (err as { status?: number }).status === 429) {
          await delay(FULL_WAIT_MS, undefined, { signal });
          continue;
        }
        left = 0;
        this.restDirect(id, err);
      }
    }
    return super.postJson(body, signal, lastRung, budget);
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
    return /^nvidia\/.*(?:nemotron|qwen4)/i.test(model) ? { reasoning_effort: 'minimal' } : undefined;
  }

  protected override adaptBody(body: Record<string, unknown>): Record<string, unknown> {
    const allowed = new Set([
      'model', 'messages', 'stream', 'stream_options', 'max_tokens', 'max_completion_tokens', 'temperature',
      'top_p', 'stop', 'tools', 'tool_choice', 'parallel_tool_calls', 'response_format', 'reasoning_effort',
      'user', 'prompt_cache_key', 'store',
    ]);
    const out = Object.fromEntries(Object.entries(body).filter(([key]) => allowed.has(key)));
    return Array.isArray(out.messages) ? { ...out, messages: foldOldMessages(out.messages, MOST_MESSAGES) } : out;
  }
}
