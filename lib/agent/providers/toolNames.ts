import { createHash } from 'node:crypto';
import { withWrittenCalls } from './textCalls';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall, ToolSpec } from './types';

/**
 * Provider tool names (Phase 5). The providers accept names matching ^[a-zA-Z0-9_-]{1,64}$. A name outside that rule,
 * such as an MCP tool with a dot in it or a name over 64 characters, is sent under an encoded name and mapped back when
 * the provider answers. Names that already fit are never changed, so built-in tools are unaffected.
 *
 * The encoding is deterministic, so the map is rebuilt for each call and needs no state. Two different originals that
 * would share an encoded name are refused: the call fails rather than running the wrong tool.
 */

const PROVIDER_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const READABLE_LENGTH = 39;
const DIGEST_LENGTH = 16;

export function isProviderSafeName(name: string): boolean {
  return PROVIDER_NAME.test(name);
}

/** The name a provider is sent for `name`: unchanged when it fits, otherwise a readable prefix plus a digest. */
export function providerToolName(name: string): string {
  if (isProviderSafeName(name)) return name;
  const digest = createHash('sha256').update(name).digest('hex').slice(0, DIGEST_LENGTH);
  const readable = name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, READABLE_LENGTH);
  return `${readable}_${digest}`;
}

export interface PreparedToolNames {
  tools: ToolSpec[];
  messages: ChatMessage[];
  /** The original name for a name the provider returned; a name nothing encoded comes back unchanged. */
  toOriginal(name: string): string;
  decodeTurn(turn: AssistantTurn): AssistantTurn;
  decodeEvent(event: ChatWithToolsStreamEvent): ChatWithToolsStreamEvent;
}

/** `mayCall` is false when the request forbids tool calls: a call written as words then stays words (see textCalls.ts). */
export function prepareToolNames(tools: ToolSpec[], messages: ChatMessage[], mayCall = true): PreparedToolNames {
  const forward = new Map<string, string>();
  const reverse = new Map<string, string>();
  const register = (original: string): void => {
    if (forward.has(original)) return;
    const encoded = providerToolName(original);
    const other = reverse.get(encoded);
    if (other !== undefined && other !== original) {
      throw new Error(`Tool names collide after encoding for the provider: "${other}" and "${original}".`);
    }
    forward.set(original, encoded);
    reverse.set(encoded, original);
  };
  for (const tool of tools) register(tool.name);
  for (const message of messages) for (const call of message.toolCalls ?? []) register(call.name);

  const encodeCall = (call: ToolCall): ToolCall => ({ ...call, name: forward.get(call.name) ?? providerToolName(call.name) });
  const decodeName = (name: string): string => reverse.get(name) ?? name;
  const decodeCall = (call: ToolCall): ToolCall => ({ ...call, name: decodeName(call.name) });

  const sent = tools.map((tool) => ({ ...tool, name: forward.get(tool.name) ?? providerToolName(tool.name) }));
  const readTurn = (turn: AssistantTurn): AssistantTurn => (mayCall ? withWrittenCalls(turn, sent) : turn);

  return {
    tools: sent,
    messages: messages.map((message) =>
      message.toolCalls?.length ? { ...message, toolCalls: message.toolCalls.map(encodeCall) } : message,
    ),
    toOriginal: decodeName,
    decodeTurn: (given) => {
      const turn = readTurn(given);
      return turn.toolCalls.length ? { ...turn, toolCalls: turn.toolCalls.map(decodeCall) } : turn;
    },
    decodeEvent: (event) => {
      if (event.type === 'tool_call_delta' && event.name !== undefined) return { ...event, name: decodeName(event.name) };
      if (event.type === 'final') {
        const turn = readTurn(event.turn);
        return { ...event, turn: { ...turn, toolCalls: turn.toolCalls.map(decodeCall) } };
      }
      return event;
    },
  };
}
