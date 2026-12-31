/**
 * Tool calls a model wrote as words. Free models sometimes answer with their own call markup as plain text, such as
 * "<tool_call>{...}</tool_call>". The turn then looked finished, and the person was shown the markup (Tic, 31 Dec 2026).
 *
 * The rule is strict on purpose, because the same markup can stand in a page or a file the model quotes: the whole reply must be the
 * markup and nothing else, every call must name a tool that was offered, and its arguments must be a complete object. Any other
 * reply is left exactly as it is. A call read this way passes the same approvals as any other.
 */
import type { AssistantTurn, ToolCall, ToolSpec } from './types';

type Read = { name: string; input: Record<string, unknown> };

/** One whole call at the start of the text, in a form a model has been seen to write or documents. */
const FORMS: Array<{ at: RegExp; read: (match: RegExpExecArray) => Read | null }> = [
  { at: /^<\|message_model\|>\s*([\w.:-]+)?\s*<\|content_invoke_tool_json\|>([\s\S]*?)<\|(?:end_message|end|eot_id)\|>/, read: (m) => fromJson(m[2]!, m[1]) },
  { at: /^<\|tool_call_begin\|>\s*(?:functions\.)?([\w.-]+?)(?::\d+)?\s*<\|tool_call_argument_begin\|>([\s\S]*?)<\|tool_call_end\|>/, read: (m) => named(m[1]!, object(m[2]!)) },
  { at: /^<(tool_call|function_call)>\s*(\{[\s\S]*?\})\s*<\/\1>/, read: (m) => fromJson(m[2]!) },
  { at: /^<tool_call>\s*([\w.-]+)\s*((?:<arg_key>[\s\S]*?<\/arg_key>\s*<arg_value>[\s\S]*?<\/arg_value>\s*)*)<\/tool_call>/, read: (m) => named(m[1]!, pairs(m[2]!, /<arg_key>([\s\S]*?)<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g)) },
  { at: /^(?:<tool_call>\s*)?<function=([\w.-]+)>\s*((?:<parameter=[\w.-]+>[\s\S]*?<\/parameter>\s*)*)<\/function>(?:\s*<\/tool_call>)?/, read: (m) => named(m[1]!, pairs(m[2]!, /<parameter=([\w.-]+)>([\s\S]*?)<\/parameter>/g)) },
];
/** Marks around a list of calls, which say nothing themselves. */
const WRAPPER = /^<\|tool_calls_section_(?:begin|end)\|>/;
const MAX_CALLS = 20;

function object(json: string): Record<string, unknown> | null {
  try {
    let value: unknown = JSON.parse(json);
    if (typeof value === 'string') value = JSON.parse(value);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const named = (name: string, input: Record<string, unknown> | null): Read | null => (input ? { name, input } : null);

/** {"name": ..., "arguments" | "args" | "input" | "parameters": {...}}. The name may stand outside the object as well. */
function fromJson(json: string, outside?: string): Read | null {
  const value = object(json);
  if (!value) return null;
  const name = typeof value.name === 'string' ? value.name : outside;
  if (!name || (outside && outside !== name)) return null;
  const given = value.arguments ?? value.args ?? value.input ?? value.parameters ?? {};
  return named(name, typeof given === 'string' ? object(given) : given && typeof given === 'object' && !Array.isArray(given) ? (given as Record<string, unknown>) : null);
}

/** Named values. One that is a number, a list or an object is read as one, unless the tool wants words there (see asWanted). */
function pairs(text: string, each: RegExp): Record<string, unknown> {
  return Object.fromEntries([...text.matchAll(each)].map((m) => [m[1]!.trim(), m[2]!.replace(/^\n|\n$/g, '')]));
}

function asWanted(input: Record<string, unknown>, tool: ToolSpec): Record<string, unknown> {
  const wanted = ((tool.inputSchema as { properties?: Record<string, { type?: unknown }> }).properties ?? {});
  return Object.fromEntries(Object.entries(input).map(([key, value]) => {
    const type = wanted[key]?.type;
    if (typeof value !== 'string' || typeof type !== 'string' || type === 'string') return [key, value];
    try {
      return [key, JSON.parse(value) as unknown];
    } catch {
      return [key, value];
    }
  }));
}

/** The calls when the whole text is call markup for offered tools, or null. */
export function callsWrittenAsText(text: string, tools: readonly ToolSpec[]): ToolCall[] | null {
  let rest = text.trim();
  if (!rest.startsWith('<') || !tools.length) return null;
  const calls: ToolCall[] = [];
  while (rest) {
    const wrapper = WRAPPER.exec(rest);
    if (wrapper) { rest = rest.slice(wrapper[0].length).trim(); continue; }
    let found: Read | null = null;
    for (const form of FORMS) {
      const match = form.at.exec(rest);
      found = match && form.read(match);
      if (match && found) { rest = rest.slice(match[0].length).trim(); break; }
    }
    const tool = found && tools.find((item) => item.name === found!.name);
    if (!found || !tool || calls.length >= MAX_CALLS) return null;
    calls.push({ id: `written_${Date.now().toString(36)}_${calls.length}`, name: tool.name, input: asWanted(found.input, tool) });
  }
  return calls.length ? calls : null;
}

/** The turn with calls it wrote as words turned into calls. Any other turn is returned as it is. */
export function withWrittenCalls(turn: AssistantTurn, tools: readonly ToolSpec[]): AssistantTurn {
  if (turn.toolCalls.length || turn.stopReason === 'max_tokens') return turn;
  const calls = callsWrittenAsText(turn.text, tools);
  return calls ? { ...turn, text: '', toolCalls: calls, stopReason: 'tool_use' } : turn;
}
