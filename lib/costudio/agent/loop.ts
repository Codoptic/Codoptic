/**
 * One turn of the film agent. It runs on the shared provider stream, as Codesign's loop does, so keys, fallback and retries are
 * the same. Each tool call goes through runFilmTool, so a bad call returns a plain line to the model instead of ending the turn.
 * Stop aborts the stream and the turn returns at once.
 */
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolSpec } from '@/lib/agent/providers/types';
import { runFilmTool, TOOL_SPECS, type FilmContext, type FilmPort } from './tools';

export const MAX_FILM_STEPS = 12;

export type TurnStream = (messages: ChatMessage[], tools: ToolSpec[], signal?: AbortSignal) => AsyncIterable<ChatWithToolsStreamEvent>;

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; name: string; ok: boolean; summary: string }
  | { type: 'done'; reason: 'answered' | 'steps' | 'stopped' | 'error'; text: string; message?: string };

export interface TurnArgs {
  system: string;
  user: string;
  history?: ChatMessage[];
  port: FilmPort;
  ctx: FilmContext;
  stream: TurnStream;
  signal?: AbortSignal;
  emit?: (event: AgentEvent) => void;
  maxSteps?: number;
}

export interface TurnResult {
  text: string;
  reason: 'answered' | 'steps' | 'stopped' | 'error';
  added: ChatMessage[];
  message?: string;
}

export async function runFilmTurn(args: TurnArgs): Promise<TurnResult> {
  const emit = args.emit ?? (() => undefined);
  const maxSteps = args.maxSteps ?? MAX_FILM_STEPS;
  const added: ChatMessage[] = [{ role: 'user', content: args.user }];
  const messages: ChatMessage[] = [{ role: 'system', content: args.system }, ...(args.history ?? []), ...added];
  const finish = (reason: TurnResult['reason'], text: string, message?: string): TurnResult => {
    emit({ type: 'done', reason, text, ...(message ? { message } : {}) });
    return { text, reason, added, ...(message ? { message } : {}) };
  };
  let said = '';

  for (let step = 0; step < maxSteps; step++) {
    if (args.signal?.aborted) return finish('stopped', said);
    let turn: AssistantTurn | undefined;
    try {
      for await (const event of args.stream(messages, TOOL_SPECS, args.signal)) {
        if (event.type === 'text_delta') {
          said += event.delta;
          emit({ type: 'text', delta: event.delta });
        } else if (event.type === 'final') {
          turn = event.turn;
        }
      }
    } catch (err) {
      if (args.signal?.aborted) return finish('stopped', said);
      return finish('error', said, err instanceof Error ? err.message : 'The model did not answer. Try again.');
    }
    if (!turn) return finish('error', said, 'The model ended without an answer. Try again.');
    const assistant: ChatMessage = { role: 'assistant', content: turn.text, ...(turn.toolCalls.length ? { toolCalls: turn.toolCalls } : {}) };
    messages.push(assistant);
    added.push(assistant);
    if (turn.toolCalls.length === 0) return finish('answered', turn.text.trim() || said);

    const results = [];
    for (const call of turn.toolCalls) {
      const out = await runFilmTool(call.name, call.input ?? {}, args.port, args.ctx);
      emit({ type: 'tool', name: call.name, ok: !out.isError, summary: out.text.split('\n')[0]?.slice(0, 160) ?? '' });
      results.push({ toolCallId: call.id, content: out.text, isError: out.isError === true });
    }
    const toolMessage: ChatMessage = { role: 'tool', content: '', toolResults: results };
    messages.push(toolMessage);
    added.push(toolMessage);
  }
  return finish('steps', said, `The agent used all ${maxSteps} steps. Ask again to carry on from here.`);
}
