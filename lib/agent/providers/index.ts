import { isProgressEvent } from './types';
import { EFFORT_LABELS, effortRefusalKind, effortRefusedBy, rememberEffortRefusal, type EffortLevel } from './effort';
import { OpenAIProvider } from './openai';
import { AnthropicProvider } from './anthropic';
import { GeminiProvider } from './gemini';
import { FoundryProvider } from './foundry';
import { GrokProvider } from './grok';
import { LocalModelProvider } from './local';
import { MistralProvider } from './mistral';
import { DeepSeekProvider } from './deepseek';
import { NvidiaProvider } from './nvidia';
import { OpenRouterProvider } from './openrouter';
import { FreeRouterProvider } from './freerouter';
import { FallbackProvider, freeRouterToNimModel } from './fallback';
import { prepareToolNames } from './toolNames';
import { collectPoolKeys, codopticEnv, POOL_PREFIXES } from './keyPool';
import { getProviderFastModel, getProviderRescueModel } from '../utils/provider-models';
export { resolveProviderApiKey, providerKeyHint, resolveProviderEndpoint, PROVIDER_POOL } from './credentials';
import type {
  Provider,
  ProviderId,
  ProviderConfig,
  ChatParams,
  ChatMessage,
  RetryListener,
  ValidationResult,
  AssistantTurn,
  ToolSpec,
  ToolCall,
  ToolResultMessage,
  ToolStopReason,
  ChatWithToolsStreamEvent,
} from './types';
import { defaultIsRetryable, withRetry, type RetryError } from './retry';
import { MODEL_CALL_REQUESTS, RetryBudget, unwrapBudget } from './requestBudget';
import { describeTurn, recordTurn, replayTurn, turnTransport } from './cassette';
import { recordModelReply, tokensFromChars, type UsageContext } from '@/lib/analytics/record';

/**
 * Every model reply is counted here, once, whatever calls it. A caller names what the reply was for (usage.kind); a caller that
 * names nothing is counted as "other", so nothing goes missing. `usage: false` is for a call inside another that counts it.
 */
function noteReply(session: ProviderSession, messages: ChatMessage[], turn: AssistantTurn, usage: UsageContext | false | undefined, ms: number): void {
  if (usage === false) return;
  // A failure in the record must never fail the reply that was already paid for.
  try {
    const chars = messages.reduce((sum, message) => sum + (typeof message.content === 'string' ? message.content.length : 0), 0);
    const toolChars = turn.toolCalls.reduce((sum, call) => sum + JSON.stringify(call.input ?? {}).length, 0);
    recordModelReply({
      provider: session.id,
      model: session.model,
      context: usage,
      usage: turn.usage,
      estimatedInput: tokensFromChars(chars),
      estimatedOutput: tokensFromChars(turn.text.length + toolChars),
      tools: turn.toolCalls.map((call) => call.name),
      ms,
    });
  } catch (error) {
    console.error('[usage] a reply was not counted', error instanceof Error ? error.message : 'failed');
  }
}

export {
  OPENAI_MODELS,
  ANTHROPIC_MODELS,
  GEMINI_MODELS,
  GROK_MODELS,
  PROVIDER_DEFAULTS,
  getProviderDefaultModel,
} from '../utils/provider-models';
export const PROVIDER_ENV: Record<ProviderId, string> = {
  freerouter: 'FREE_ROUTER_API_KEY',
  openai: 'OPENAI_API_KEY',
  anthropic: 'CLAUDE_API_KEY',
  gemini: 'GEMINI_API_KEY',
  foundry: 'FOUNDRY_API_KEY',
  grok: 'GROK_API_KEY',
  local: 'LOCAL_MODEL_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  nvidia: 'NVIDIA_NIM_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

function nimFallbackEnabled(): boolean {
  const env = codopticEnv();
  if (/^(0|false|off|no)$/i.test(env.CODOPTIC_NIM_FALLBACK ?? '')) return false;
  return collectPoolKeys(POOL_PREFIXES.nvidia, env).length > 0;
}

export function getDefaultProvider(): ProviderId {
  const env = process.env.CODOPTIC_DEFAULT_PROVIDER?.toLowerCase();
  if (
    env === 'freerouter' ||
    env === 'openai' ||
    env === 'anthropic' ||
    env === 'gemini' ||
    env === 'foundry' ||
    env === 'grok' ||
    env === 'local' ||
    env === 'mistral' ||
    env === 'deepseek' ||
    env === 'nvidia' ||
    env === 'openrouter'
  ) {
    return env;
  }
  return 'freerouter';
}

export function makeProvider(id: ProviderId, cfg: ProviderConfig): Provider {
  switch (id) {
    case 'freerouter': {
      const primary = new FreeRouterProvider(cfg);
      if (!nimFallbackEnabled()) return primary;
      // FreeRouter first; direct NVIDIA NIM (own key pool) when the gateway is down or saturated.
      return new FallbackProvider(
        { provider: primary, mapModel: (model) => model },
        { provider: new NvidiaProvider({ apiKey: '' }), mapModel: (model) => freeRouterToNimModel(model) },
        undefined,
        // A stalled main model degrades to the fast model rather than retrying the same upstream.
        getProviderFastModel('freerouter', ''),
        // A model the gateway refuses (retired, degraded upstream) moves to an alias the gateway keeps routed.
        (model) => getProviderRescueModel('freerouter', model),
      );
    }
    case 'openai':
      return new OpenAIProvider(cfg);
    case 'anthropic':
      return new AnthropicProvider(cfg);
    case 'gemini':
      return new GeminiProvider(cfg);
    case 'foundry':
      return new FoundryProvider(cfg);
    case 'grok':
      return new GrokProvider(cfg);
    case 'local':
      return new LocalModelProvider(cfg);
    case 'mistral':
      return new MistralProvider(cfg);
    case 'deepseek':
      return new DeepSeekProvider(cfg);
    case 'nvidia':
      return new NvidiaProvider(cfg);
    case 'openrouter':
      return new OpenRouterProvider(cfg);
  }
}

export interface ProviderSession {
  id: ProviderId;
  model: string;
  endpoint?: string;
  apiKey: string;
  temperature?: number;
  maxTokens?: number;
  contextWindow?: number;
  thinking?: boolean;
}

/** Wraps provider validation with the same transient-error retry policy as chat calls. */
export async function validateWithRetry(
  session: ProviderSession,
  opts: {
    signal?: AbortSignal;
    onRetry?: RetryListener;
  } = {},
): Promise<ValidationResult> {
  const provider = makeProvider(session.id, {
    apiKey: session.apiKey,
    endpoint: session.endpoint,
    temperature: session.temperature,
    maxTokens: session.maxTokens,
    contextWindow: session.contextWindow,
    thinking: session.thinking,
  });
  return withRetry(
    async () => {
      const result = await provider.validate(session.model);
      if (!result.ok) {
        const err: RetryError = new Error(result.error ?? 'Provider validation failed');
        if (defaultIsRetryable(err)) throw err;
      }
      return result;
    },
    { signal: opts.signal, onRetry: opts.onRetry, cooldownKey: cooldownKey(session) },
  );
}

/** Wraps a provider call with bounded retry (withRetry's attempt cap) and cancellation. */
export async function chatWithRetry(
  session: ProviderSession,
  messages: ChatMessage[],
  opts: {
    signal?: AbortSignal;
    onRetry?: RetryListener;
    jsonSchema?: Record<string, unknown>;
    /** What the reply is for, in the usage record. See noteReply. */
    usage?: UsageContext | false;
  } = {},
): Promise<string> {
  // Temperature stays out on purpose (reasoning models reject sampling overrides), but the output
  // cap is honoured so local models with small context windows keep working.
  const provider = makeProvider(session.id, {
    apiKey: session.apiKey,
    endpoint: session.endpoint,
    maxTokens: session.maxTokens,
    contextWindow: session.contextWindow,
    thinking: session.thinking,
  });
  const started = Date.now();
  const text = await withRetry(
    () => {
      // Motivation vs Logic: Keep payloads minimal so providers don't reject unsupported sampling overrides.
      const params: ChatParams = {
        model: session.model,
        messages,
        signal: opts.signal,
        jsonSchema: opts.jsonSchema,
      };
      return provider.chat(params);
    },
    { signal: opts.signal, onRetry: opts.onRetry, cooldownKey: cooldownKey(session) },
  );
  // A plain reply has no usage figures from the provider, so its tokens are counted from the text.
  noteReply(session, messages, { text, toolCalls: [], stopReason: 'end_turn' }, opts.usage, Date.now() - started);
  return text;
}

/**
 * Run a single native tool-calling round-trip (one assistant turn). The multi-turn
 * loop itself lives in the runtime; this only wraps one provider call in the shared
 * retry/cooldown policy. Throws if the provider has no tool-calling support.
 */
export async function chatTurnWithTools(
  session: ProviderSession,
  messages: ChatMessage[],
  tools: ToolSpec[],
  opts: {
    signal?: AbortSignal;
    onRetry?: RetryListener;
    toolChoice?: 'auto' | 'none' | 'required';
    maxTokens?: number;
    retryBudget?: RetryBudget;
    /** See RetryOptions.maxStatedWaitMs. */
    maxStatedWaitMs?: number;
    /** What the reply is for, in the usage record. See noteReply. */
    usage?: UsageContext | false;
    /** See ChatWithToolsParams.effort. */
    effort?: EffortLevel;
  } = {},
): Promise<AssistantTurn> {
  const provider = makeProvider(session.id, {
    apiKey: session.apiKey,
    endpoint: session.endpoint,
    temperature: session.temperature,
    maxTokens: session.maxTokens,
    contextWindow: session.contextWindow,
    thinking: session.thinking,
  });
  if (!provider.chatWithTools) {
    throw new Error(`Provider ${session.id} does not support tool-calling.`);
  }
  const names = prepareToolNames(tools, messages, opts.toolChoice !== 'none');
  const started = Date.now();
  const turn = await withRetry(
    () =>
      sendWithEffort(session, opts.effort, (effort) =>
        provider.chatWithTools!({
          model: session.model,
          messages: names.messages,
          tools: names.tools,
          toolChoice: opts.toolChoice,
          maxTokens: opts.maxTokens ?? session.maxTokens,
          signal: opts.signal,
          budget: opts.retryBudget,
          ...(effort ? { effort } : {}),
        }),
      ),
    {
      signal: opts.signal,
      onRetry: opts.onRetry,
      cooldownKey: cooldownKey(session),
      retryBudget: opts.retryBudget,
      budgetCountsRequests: provider.countsRequests === true,
      maxStatedWaitMs: opts.maxStatedWaitMs,
    },
  ).catch((err: unknown) => {
    throw unwrapBudget(err);
  });
  const decoded = names.decodeTurn(turn);
  noteReply(session, messages, decoded, opts.usage, Date.now() - started);
  return decoded;
}

type StreamTurnOptions = {
  signal?: AbortSignal;
  onRetry?: RetryListener;
  toolChoice?: 'auto' | 'none' | 'required';
  maxTokens?: number;
  /** See RetryOptions.maxStatedWaitMs. Set by an unattended run. */
  maxStatedWaitMs?: number;
  /** The requests this model step may send, when the agent loop owns the step (see requestBudget.ts). */
  budget?: RetryBudget;
  /** See ChatWithToolsParams.thinking. */
  thinking?: 'off' | 'on';
  /** See ChatWithToolsParams.silentThinkingMs. */
  silentThinkingMs?: number;
  /** See ChatWithToolsParams.asksAgain. */
  asksAgain?: boolean;
  /** See ChatWithToolsParams.effort. */
  effort?: EffortLevel;
  /** See ChatWithToolsParams.begin. */
  begin?: string;
  /** See ChatWithToolsParams.promptCacheKey. */
  promptCacheKey?: string;
  /** What the reply is for, in the usage record. See noteReply. */
  usage?: UsageContext | false;
};

let liveTurnForTests: ((session: ProviderSession, messages: ChatMessage[], tools: ToolSpec[], opts: StreamTurnOptions) => AsyncGenerator<ChatWithToolsStreamEvent>) | null = null;

/** Test code only: replaces the network call under record and replay. Pass null to restore it. */
export function setLiveTurnForTests(
  fn: ((session: ProviderSession, messages: ChatMessage[], tools: ToolSpec[], opts: StreamTurnOptions) => AsyncGenerator<ChatWithToolsStreamEvent>) | null,
): void {
  liveTurnForTests = fn;
}

/**
 * One streamed model turn. Off by default; CODOPTIC_RECORD_DIR records each turn to a cassette and
 * CODOPTIC_REPLAY_FILE answers turns from one without network (see cassette.ts).
 */
export async function* chatTurnWithToolsStream(
  session: ProviderSession,
  messages: ChatMessage[],
  tools: ToolSpec[],
  opts: StreamTurnOptions = {},
): AsyncGenerator<ChatWithToolsStreamEvent> {
  const started = Date.now();
  try {
    for await (const event of streamTurns(session, messages, tools, opts)) {
      if (event.type === 'final') noteReply(session, messages, event.turn, opts.usage, Date.now() - started);
      yield event;
    }
  } catch (err) {
    // A call that ran out of requests reports the failure that used them, so the caller retries the outage it was.
    throw unwrapBudget(err);
  }
}

async function* streamTurns(
  session: ProviderSession,
  messages: ChatMessage[],
  tools: ToolSpec[],
  opts: StreamTurnOptions,
): AsyncGenerator<ChatWithToolsStreamEvent> {
  const live = liveTurnForTests ?? liveChatTurnWithToolsStream;
  const transport = turnTransport();
  if (transport.kind === 'live') {
    yield* live(session, messages, tools, opts);
    return;
  }
  const described = describeTurn({ model: session.model, messages, tools, toolChoice: opts.toolChoice, thinking: opts.thinking });
  if (transport.kind === 'replay') {
    yield* replayTurn(transport.replayer.take(described));
    return;
  }
  yield* recordTurn(transport.file, described, live(session, messages, tools, opts));
}

async function* liveChatTurnWithToolsStream(
  session: ProviderSession,
  messages: ChatMessage[],
  tools: ToolSpec[],
  opts: StreamTurnOptions,
): AsyncGenerator<ChatWithToolsStreamEvent> {
  const provider = makeProvider(session.id, {
    apiKey: session.apiKey,
    endpoint: session.endpoint,
    temperature: session.temperature,
    maxTokens: session.maxTokens,
    contextWindow: session.contextWindow,
    thinking: session.thinking,
  });
  const names = prepareToolNames(tools, messages, opts.toolChoice !== 'none');
  // One count of requests for this model call: the stream and any non-stream retry spend from it (see requestBudget.ts).
  const retryBudget = opts.budget ?? new RetryBudget(MODEL_CALL_REQUESTS);
  const params = {
    model: session.model,
    messages: names.messages,
    tools: names.tools,
    toolChoice: opts.toolChoice,
    maxTokens: opts.maxTokens ?? session.maxTokens,
    signal: opts.signal,
    budget: retryBudget,
    ...(opts.thinking ? { thinking: opts.thinking } : {}),
    ...(opts.silentThinkingMs ? { silentThinkingMs: opts.silentThinkingMs } : {}),
    ...(opts.asksAgain ? { asksAgain: true } : {}),
    ...(opts.begin ? { begin: opts.begin } : {}),
    ...(opts.promptCacheKey ? { promptCacheKey: opts.promptCacheKey } : {}),
    // A model that refused this form of the setting (a level, or Off) once is not sent it again (see withEffortFallback).
    ...(opts.effort && !effortRefusedBy(session.id, session.model, effortRefusalKind(opts.effort)) ? { effort: opts.effort } : {}),
  };
  if (provider.chatWithToolsStream) {
    // A provider that counts its own requests spends them as it sends them; any other gets one for the stream attempt.
    if (!provider.countsRequests) retryBudget.take();
    retryBudget.beginAttempt();
    let emitted = false;
    try {
      for await (const event of withEffortFallback(session, params, (p) => provider.chatWithToolsStream!(p))) {
        if (!isProgressEvent(event)) emitted = true;
        yield names.decodeEvent(event);
      }
      return;
    } catch (err) {
      // Root Cause vs Logic: re-running the turn after deltas reached the caller spliced two
      // answers together. Only fall back to a non-streamed turn before any output, and never
      // after a user cancel.
      if (emitted || (err as { name?: string })?.name === 'AbortError') throw err;
      // A stall (no data before the timeout) already had its retries and provider fallback; a
      // non-streamed retry of the same stalled model added up to ~10 more minutes before failing.
      if ((err as { timedOut?: boolean })?.timedOut) throw err;
      // A refusal (a 4xx that another try will not change) is the same on the non-streamed call: sending it again only
      // doubles the requests. Only a fault that may pass (408, 409, 425, 429 or a 5xx) gets the non-streamed try.
      if (isRefusal(err)) throw err;
      // A loop-owned step's retry is the loop's next try, which waits first. A non-streamed try here would spend one of the
      // step's requests straight away, so the waits would be shorter than the step's schedule.
      if (retryBudget.isLoopOwned()) throw err;
      yield { type: 'status', message: 'Streaming unavailable; falling back to a stable model turn.' };
    }
  }

  yield { type: 'status', message: 'Waiting for model turn.' };
  // The streaming caller counts this reply when its final event passes, so the fallback must not count it a second time.
  const turn = await chatTurnWithTools(session, messages, tools, { ...opts, retryBudget, usage: false });
  if (turn.text) yield { type: 'text_delta', delta: turn.text };
  yield { type: 'final', turn };
}

/**
 * One non-streamed call with the level. A 400 on the level is retried once without it, and the model is not sent that form
 * of the setting again (the same rule as withEffortFallback). Used by the non-streamed fallback as well.
 */
async function sendWithEffort<T>(
  session: ProviderSession,
  effort: EffortLevel | undefined,
  call: (effort: EffortLevel | undefined) => Promise<T>,
): Promise<T> {
  if (!effort || effortRefusedBy(session.id, session.model, effortRefusalKind(effort))) return call(undefined);
  try {
    return await call(effort);
  } catch (err) {
    if ((err as { status?: number })?.status !== 400) throw err;
  }
  const result = await call(undefined);
  rememberEffortRefusal(session.id, session.model, effortRefusalKind(effort));
  return result;
}

/**
 * Sends the effort level. A provider that refuses it with a 400, before any answer has started, gets the same turn once more
 * without it, and that model is not sent the level again. The refusal is kept only when that retry works, so an unrelated 400
 * is not held against the model.
 */
async function* withEffortFallback<P extends { effort?: EffortLevel }>(
  session: ProviderSession,
  params: P,
  run: (p: P) => AsyncIterable<ChatWithToolsStreamEvent>,
): AsyncGenerator<ChatWithToolsStreamEvent> {
  if (!params.effort) {
    yield* run(params);
    return;
  }
  let emitted = false;
  try {
    for await (const event of run(params)) {
      if (!isProgressEvent(event)) emitted = true;
      yield event;
    }
    return;
  } catch (err) {
    if (emitted || (err as { name?: string })?.name === 'AbortError' || (err as { status?: number })?.status !== 400) throw err;
  }
  yield { type: 'status', message: `${session.model} does not take the ${EFFORT_LABELS[params.effort].toLowerCase()} effort setting; asking it without.` };
  const { effort: _dropped, ...withoutEffort } = params;
  yield* run(withoutEffort as P);
  rememberEffortRefusal(session.id, session.model, effortRefusalKind(params.effort));
}

function cooldownKey(session: ProviderSession): string {
  return `${session.id}:${session.model}:${session.endpoint ?? 'default'}`;
}

export type {
  Provider,
  ProviderId,
  ProviderConfig,
  ChatMessage,
  ChatParams,
  RetryListener,
  ValidationResult,
  AssistantTurn,
  ToolSpec,
  ToolCall,
  ToolResultMessage,
  ToolStopReason,
  ChatWithToolsStreamEvent,
};

/** A 4xx other than the ones that can pass by themselves (timeout, conflict, too early, rate limit). */
function isRefusal(err: unknown): boolean {
  const status = (err as { status?: number } | undefined)?.status;
  return typeof status === 'number' && status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status);
}
