import type { EffortLevel } from './effort';
import type { RetryBudget } from './requestBudget';
export type ProviderId =
  | 'freerouter'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'foundry'
  | 'grok'
  | 'local'
  | 'mistral'
  | 'deepseek'
  | 'nvidia'
  | 'openrouter';

/** A single tool call requested by the model. `input` is always a parsed object. */
export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /**
   * The argument text as it arrived, when the reply was cut off before it formed valid JSON (output limit, dropped stream).
   * Never executed as is: the loop may recover a cut-off file write from it (see salvageCutOffWrite).
   */
  partialArguments?: string;
  /** The reply was whole, but these arguments are not valid JSON: why, for the model. Never executed. */
  invalidArguments?: string;
}

/** A picture a tool returned, base64 without a data-URL prefix. Only sent to a model that takes images. */
export interface ToolImage {
  mediaType: string;
  data: string;
}

/** The runtime's answer to a tool call, fed back into the next turn. */
/** Why a call was not allowed to run: the autonomy mode, an approval it needs, the person, no answer in time, or a rule no mode lifts. */
export type ToolRefusal = 'mode' | 'needs_approval' | 'rejected' | 'unanswered' | 'always_blocked';

export interface ToolResultMessage {
  toolCallId: string;
  content: string;
  isError?: boolean;
  /** Set when the call did not run because it was not allowed to, and why. */
  refused?: ToolRefusal;
  /** Pictures the tool returned (read_file on a screenshot). The text in `content` always describes them too. */
  images?: ToolImage[];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** Present on assistant turns where the model requested tool calls. */
  toolCalls?: ToolCall[];
  /** Present on `role: 'tool'` turns carrying the results of prior tool calls. */
  toolResults?: ToolResultMessage[];
  /** Pictures a person attached to this message. Only sent to a model that takes images; never saved with the thread. */
  images?: ToolImage[];
  /**
   * Set on a `user` message the harness wrote: 'note' for a one-off instruction, 'reload' for a block it rebuilds after each
   * compaction. Unset means a person wrote it. Read this, never the wording: a person may write anything.
   */
  harness?: 'note' | 'reload';
  /**
   * On a compaction summary: the working state of the messages it replaced, which the next one starts from. Kept by the
   * harness and saved with the thread; it is not sent to a provider.
   */
  work?: unknown;
}

/** 'error': the provider ended the turn because it could not form a valid response (for example a malformed function call). */
export type ToolStopReason = 'tool_use' | 'end_turn' | 'max_tokens' | 'refusal' | 'error';

/** A tool the model may call during a tool-use loop. */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema (object at root) describing the tool's input. */
  inputSchema: Record<string, unknown>;
}

/** One assistant turn from a tool-use round-trip. */
export interface AssistantTurn {
  text: string;
  toolCalls: ToolCall[];
  stopReason: ToolStopReason;
  /** cachedTokens: the part of the prompt read from a provider's cache, when the provider says so. */
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number; cachedTokens?: number };
}

/** One request to one model, as it ended. A call that rotated keys or fell back to another model has several. */
export interface ModelAttempt {
  /** The model was silent too long and is asked again with hidden thinking off. */
  thinkingOff?: boolean;
  provider: ProviderId;
  /** The model asked for on this attempt. */
  model: string;
  /** The model the gateway says answered, when it names one and it is not the one asked for. */
  servedBy?: string;
  outcome: 'answered' | 'failed' | 'stalled';
  ms: number;
  /** Why it did not answer: the HTTP status and a short reason. */
  status?: number;
  reason?: string;
}

export type ChatWithToolsStreamEvent =
  | { type: 'status'; message: string }
  | { type: 'attempt'; attempt: ModelAttempt }
  | { type: 'text_delta'; delta: string }
  /** Hidden reasoning tokens (NIM `reasoning_content`); shown as progress, never as the answer. */
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'tool_call_delta'; toolCallId: string; name?: string; inputDelta?: string }
  | { type: 'final'; turn: AssistantTurn };

/** Progress about a call, not output from the model: after one of these the call can still be tried again elsewhere. */
export function isProgressEvent(event: ChatWithToolsStreamEvent): boolean {
  return event.type === 'status' || event.type === 'attempt';
}

export interface ChatWithToolsParams {
  messages: ChatMessage[];
  model: string;
  /** The requests this model call may still send. See requestBudget.ts. Providers that do not count their own requests ignore it. */
  budget?: RetryBudget;
  tools: ToolSpec[];
  toolChoice?: 'auto' | 'none' | 'required';
  maxTokens?: number;
  signal?: AbortSignal;
  /**
   * 'off' asks a model that thinks before answering not to, where the provider knows a switch for it; ignored otherwise.
   * For replies that only carry content already decided (a file continued as plain text).
   * 'on' lets it think even where a provider turns thinking off to save time: for a judgement, where being right is worth the wait.
   */
  thinking?: 'off' | 'on';
  /**
   * How hard the model thinks, when the run set a level (see effort.ts). Not sent with thinking 'off', so the silent-thinking
   * retry and the other thinking-off turns keep their behaviour.
   */
  effort?: EffortLevel;
  /** With thinking 'on': after this long without a word, the reply is asked for again without thinking. */
  silentThinkingMs?: number;
  /**
   * The caller asks a failed turn again from the same history. Only then is a reply given up for trickling once some of it was shown:
   * for anyone else a slow whole answer is better than half of one.
   */
  asksAgain?: boolean;
  /**
   * The first words of the reply, already written for the model where the provider can go on from them; ignored otherwise, and
   * with tools. The turn's text has them either way they were used, so a caller reads one shape.
   */
  begin?: string;
  /**
   * A key that is the same on every request of one session, so a provider's prompt cache can reuse the shared prefix. Sent
   * only to providers known to accept it (see OpenAICompatibleProvider.acceptsPromptCacheKey).
   */
  promptCacheKey?: string;
}

export interface ChatParams {
  messages: ChatMessage[];
  model: string;
  /** JSON schema for structured output. Provider adapts to its native equivalent. */
  jsonSchema?: Record<string, unknown>;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ValidationResult {
  ok: boolean;
  error?: string;
}

export interface RetryNotice {
  attempt: number;
  delayMs: number;
  reason: string;
}

export interface ProviderConfig {
  apiKey: string;
  endpoint?: string;
  temperature?: number;
  maxTokens?: number;
  /** Local models only: the context window the person set, instead of what the server or Codoptic would pick. */
  contextWindow?: number;
  /** Local models only: false asks a model that thinks before answering not to. Unset leaves the model's own behaviour. */
  thinking?: boolean;
}

export interface Provider {
  id: ProviderId;
  validate(model: string): Promise<ValidationResult>;
  chat(params: ChatParams): Promise<string>;
  /** Optional native multi-turn tool-calling. One round-trip → one assistant turn. */
  chatWithTools?(params: ChatWithToolsParams): Promise<AssistantTurn>;
  /** Optional native streaming tool-calling. Must yield exactly one final turn event. */
  chatWithToolsStream?(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent>;
  /** True when the provider spends the call's budget once per request it sends, so the retry layer must not count the attempt too. */
  readonly countsRequests?: boolean;
}

export type RetryListener = (notice: RetryNotice) => void;
