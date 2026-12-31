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

/** Why a change was refused, for the person: the reasons alone, without the steps meant for the model. */
function forPerson(text: string): string {
  const lines = text.split('\n').map((l) => l.replace(/^- /, '').trim()).filter((l) => l && !/:$/.test(l));
  const plain = lines.join(' ').split(/(?<=[.!?])\s+/).filter((x) => !/\b[a-z]+_[a-z]+\b|send it again/.test(x)).join(' ');
  return plain || 'The change could not be made. Try saying it another way.';
}

/** Words that say something was changed. They are only true of a turn that saved something. */
const CLAIMS_CHANGE = /\b(?:done|is now|are now|now (?:says|reads|shows)|(?:i(?:'ve| have)? |have |has been |been )?(?:changed|updated|replaced|added|removed|renamed|moved|shortened|made|set) (?:the|it|shot|shots|a|an|to|your)\b)/i;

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
  // Whether anything the person asked for was saved, and why the last refused change was refused.
  let saved = false;
  let refused = '';
  let reminded = false;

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
    if (turn.toolCalls.length === 0) {
      // Every change was refused, and the model still answers. It said "Done" over five refused changes (31 Dec 2026), so it is
      // told once, and after that the answer is what really happened.
      if (refused && !saved) {
        if (reminded) return finish('error', '', `Nothing was changed. ${forPerson(refused)}`);
        reminded = true;
        const note: ChatMessage = { role: 'user', content: `Nothing was saved: every change was refused. The last reason: ${refused} Send the change again in a form that works.` };
        messages.push(note);
        added.push(note);
        continue;
      }
      // "Done", with nothing sent at all: the model copied its last answer from the conversation. It is told once; if it still says
      // so, the reply says plainly that nothing changed. A question about the film loses at most one step to this.
      if (!saved && CLAIMS_CHANGE.test(turn.text)) {
        if (reminded) return finish('answered', `${turn.text.trim()}\n\nNothing in the film was changed this time.`);
        reminded = true;
        const note: ChatMessage = { role: 'user', content: 'Nothing has been changed in this turn yet. If I asked for a change, read the film and send it with change_film now. If I only asked a question, answer it without saying that anything was changed.' };
        messages.push(note);
        added.push(note);
        continue;
      }
      return finish('answered', turn.text.trim() || said);
    }

    const results = [];
    for (const call of turn.toolCalls) {
      const out = await runFilmTool(call.name, call.input ?? {}, args.port, args.ctx);
      if (call.name !== 'read_film') {
        if (out.isError) refused = out.text;
        else saved = true;
      }
      emit({ type: 'tool', name: call.name, ok: !out.isError, summary: call.name === 'read_film' && !out.isError ? 'Read the film' : out.text.split('\n')[0]?.slice(0, 160) ?? '' });
      results.push({ toolCallId: call.id, content: out.text, isError: out.isError === true });
    }
    const toolMessage: ChatMessage = { role: 'tool', content: '', toolResults: results };
    messages.push(toolMessage);
    added.push(toolMessage);
  }
  if (refused && !saved) return finish('steps', '', `Nothing was changed. ${forPerson(refused)}`);
  return finish('steps', said, `The agent used all ${maxSteps} steps. Ask again to carry on from here.`);
}
