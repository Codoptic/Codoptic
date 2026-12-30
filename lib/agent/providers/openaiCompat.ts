/**
 * Shared helpers for OpenAI-shaped native tool-calling.
 *
 * OpenAI, Grok, Foundry (Azure OpenAI), and local OpenAI-compatible servers all
 * speak the same `tools` / `tool_calls` / `role:'tool'` wire format. This module
 * builds request payloads from our neutral ChatMessage[] and normalizes responses
 * into an AssistantTurn so each provider's chatWithTools stays a thin adapter.
 */
import type { AssistantTurn, ChatMessage, ToolCall, ToolSpec, ToolStopReason } from './types';

interface OpenAIToolCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

type OpenAIContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export interface OpenAIMessageOut {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | OpenAIContentPart[] | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

/**
 * True when any streamed tool call carries arguments that are not valid JSON: the connection
 * dropped (or the output limit hit) mid-call. Such a turn must never run its tools, because the
 * parsed input would silently become `{}` and a write tool would execute with no arguments.
 */
export function hasBrokenToolArguments(parts: Iterable<{ name: string; argumentsText: string }>): boolean {
  for (const part of parts) {
    if (!part.name || !part.argumentsText.trim()) continue;
    if (parseToolArguments(part.argumentsText) === undefined) return true;
  }
  return false;
}

export function safeParseJson(raw: string | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  const parsed = parseToolArguments(raw);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

/**
 * A tool call's arguments, or undefined when they are not complete JSON. Two slips weak models make in arguments that did
 * arrive whole are put right: a comma before a closing bracket, and a raw line break or tab inside a string. Nothing is ever
 * closed or added, so arguments that were cut off still read as cut off.
 */
export function parseToolArguments(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    let out = '';
    let inString = false;
    for (let at = 0; at < raw.length; at += 1) {
      const char = raw[at]!;
      if (inString) {
        if (char === '\\') out += char + (raw[(at += 1)] ?? '');
        else if (char < ' ') out += JSON.stringify(char).slice(1, -1);
        else {
          if (char === '"') inString = false;
          out += char;
        }
        continue;
      }
      if (char === '"') inString = true;
      if (char === ',' && /^\s*[}\]]/.test(raw.slice(at + 1, at + 200))) continue;
      out += char;
    }
    try {
      return JSON.parse(out);
    } catch {
      return undefined;
    }
  }
}

/** Where argument text stops being JSON, with the words around that point. */
export function jsonProblem(raw: string): string {
  try {
    JSON.parse(raw);
    return '';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const at = Number(/position (\d+)/.exec(message)?.[1] ?? NaN);
    return Number.isFinite(at) ? `${message} (near: ${raw.slice(Math.max(0, at - 40), at + 20)})` : `${message} (JSON)`;
  }
}

export function mapFinishReason(reason: string | undefined): ToolStopReason {
  switch (reason) {
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'length':
      return 'max_tokens';
    case 'content_filter':
      return 'refusal';
    default:
      return 'end_turn';
  }
}

/** Convert OpenAI-style tool specs. */
export function buildOpenAIToolSpecs(tools: ToolSpec[]): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
}

/**
 * Expand our neutral ChatMessage[] into OpenAI wire messages. A single `tool`
 * ChatMessage may carry several tool results; OpenAI requires one message per
 * result, so we fan those out here.
 */
export function buildOpenAIToolMessages(messages: ChatMessage[]): OpenAIMessageOut[] {
  const out: OpenAIMessageOut[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      const results = message.toolResults ?? [];
      for (const result of results) {
        out.push({
          role: 'tool',
          tool_call_id: result.toolCallId,
          content: result.isError ? `ERROR: ${result.content}` : result.content,
        });
      }
      // A tool message holds text only in this API. Pictures go in a user message after all the tool answers, which
      // must stay together right behind the assistant turn that asked.
      for (const result of results) {
        if (!result.images?.length) continue;
        out.push({
          role: 'user',
          content: [
            { type: 'text', text: `The tool result above returned this image (${result.content.slice(0, 200)}):` },
            ...result.images.map((image): OpenAIContentPart => ({ type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${image.data}` } })),
          ],
        });
      }
      continue;
    }
    if (message.role === 'assistant' && message.toolCalls?.length) {
      out.push({
        role: 'assistant',
        content: message.content || null,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
        })),
      });
      continue;
    }
    if (message.role === 'user' && message.images?.length) {
      out.push({
        role: 'user',
        content: [
          { type: 'text', text: message.content },
          ...message.images.map((image): OpenAIContentPart => ({ type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${image.data}` } })),
        ],
      });
      continue;
    }
    out.push({ role: message.role, content: message.content });
  }
  return out;
}

interface OpenAIChatResponse {
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string | null;
      tool_calls?: OpenAIToolCall[];
    };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
}

/** Normalize an OpenAI-shaped chat completion into an AssistantTurn. */
export function parseOpenAIToolResponse(json: OpenAIChatResponse): AssistantTurn {
  const choice = json.choices?.[0];
  const message = choice?.message;
  const text = (message?.content ?? '').trim();
  const toolCalls: ToolCall[] = (message?.tool_calls ?? [])
    .filter((call) => call.function?.name)
    .map((call, index) => ({
      id: call.id || `${call.function?.name ?? 'tool'}#${index}`,
      name: call.function?.name ?? 'unknown',
      input: safeParseJson(call.function?.arguments),
    }));

  let stopReason = mapFinishReason(choice?.finish_reason);
  // A finish_reason of tool_calls with no parsed calls degrades to end_turn so the loop can settle.
  if (stopReason === 'tool_use' && toolCalls.length === 0) stopReason = 'end_turn';
  return {
    text,
    toolCalls,
    stopReason,
    usage: {
      promptTokens: json.usage?.prompt_tokens,
      completionTokens: json.usage?.completion_tokens,
      totalTokens: json.usage?.total_tokens,
      cachedTokens: json.usage?.prompt_tokens_details?.cached_tokens,
    },
  };
}
