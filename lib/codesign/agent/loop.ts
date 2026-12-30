/**
 * The design conversation's loop. It runs on the shared provider stream (chatTurnWithToolsStream), the same path Code and
 * Research use, so keys, fallback and retries are the same. Every tool call goes through runTool, so a bad call returns a
 * readable error to the model instead of ending the turn. Stop aborts the stream and the loop returns at once.
 */
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolImage, ToolSpec as ProviderToolSpec } from '@/lib/agent/providers/types';
import { runTool, TOOL_SPECS, type ToolPort } from './tools';

/** Ends a turn after this many model steps, so a model that keeps calling tools cannot run on. */
export const MAX_DESIGN_STEPS = 12;

export type TurnStream = (messages: ChatMessage[], tools: ProviderToolSpec[], signal?: AbortSignal) => AsyncIterable<ChatWithToolsStreamEvent>;

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; name: string; ok: boolean; summary: string }
  | { type: 'done'; reason: 'answered' | 'steps' | 'stopped' | 'error'; text: string; message?: string };

export interface TurnArgs {
  system: string;
  /** The person's words for this turn, after any context the route adds. */
  user: string;
  /** Pictures the person attached to this turn, which the model can see. */
  images?: ToolImage[];
  /** Earlier turns of this conversation, as the model saw them. */
  history?: ChatMessage[];
  port: ToolPort;
  stream: TurnStream;
  signal?: AbortSignal;
  emit?: (event: AgentEvent) => void;
  maxSteps?: number;
}

export interface TurnResult {
  /** The text the model wrote for the person, across every step. */
  text: string;
  reason: 'answered' | 'steps' | 'stopped' | 'error';
  /** The messages this turn added, so the caller can keep them as history. */
  added: ChatMessage[];
}

/** The tools in the shape the provider stream takes. */
export function providerTools(): ProviderToolSpec[] {
  return TOOL_SPECS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input }));
}

export async function runDesignTurn(args: TurnArgs): Promise<TurnResult> {
  const emit = args.emit ?? (() => undefined);
  const maxSteps = args.maxSteps ?? MAX_DESIGN_STEPS;
  const added: ChatMessage[] = [{ role: 'user', content: args.user, ...(args.images?.length ? { images: args.images } : {}) }];
  const messages: ChatMessage[] = [{ role: 'system', content: args.system }, ...(args.history ?? []), ...added];
  let said = '';

  for (let step = 0; step < maxSteps; step++) {
    if (args.signal?.aborted) return finish('stopped', said, added, emit);
    let turn: AssistantTurn | undefined;
    try {
      for await (const event of args.stream(messages, providerTools(), args.signal)) {
        if (event.type === 'text_delta') {
          said += event.delta;
          emit({ type: 'text', delta: event.delta });
        } else if (event.type === 'final') {
          turn = event.turn;
        }
      }
    } catch (err) {
      if (args.signal?.aborted) return finish('stopped', said, added, emit);
      return finish('error', said, added, emit, err instanceof Error ? err.message : 'The model did not answer.');
    }
    if (args.signal?.aborted) return finish('stopped', said, added, emit);
    if (!turn) return finish('error', said, added, emit, 'The model ended without an answer.');

    // Text the model wrote beside its tool calls is kept: it is what the person reads between the changes.
    const assistant: ChatMessage = { role: 'assistant', content: turn.text, ...(turn.toolCalls.length ? { toolCalls: turn.toolCalls } : {}) };
    messages.push(assistant);
    added.push(assistant);
    if (turn.toolCalls.length === 0) return finish('answered', said, added, emit);

    const results = [];
    for (const call of turn.toolCalls) {
      const out = await runTool(call.name, call.input ?? {}, args.port);
      emit({ type: 'tool', name: call.name, ok: !out.isError, summary: out.text.split('\n')[0]?.slice(0, 160) ?? '' });
      results.push({ toolCallId: call.id, content: out.text, isError: out.isError === true });
    }
    const toolMessage: ChatMessage = { role: 'tool', content: '', toolResults: results };
    messages.push(toolMessage);
    added.push(toolMessage);
  }
  return finish('steps', said, added, emit);
}

function finish(reason: TurnResult['reason'], text: string, added: ChatMessage[], emit: (e: AgentEvent) => void, message?: string): TurnResult {
  emit({ type: 'done', reason, text, ...(message ? { message } : {}) });
  return { text, reason, added };
}
