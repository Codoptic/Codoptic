/**
 * The design conversation's loop. It runs on the shared provider stream (chatTurnWithToolsStream), the same path Code and
 * Research use, so keys, fallback and retries are the same. Every tool call goes through runTool, so a bad call returns a
 * readable error to the model instead of ending the turn. Stop aborts the stream and the loop returns at once.
 */
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolImage, ToolSpec as ProviderToolSpec } from '@/lib/agent/providers/types';
import { runTool, TOOL_SPECS, type ToolPort } from './tools';

/**
 * A safety ceiling only. A turn ends first when it makes no progress: three steps in a row with no change, or the same
 * call twice with no change. A long deck needs many steps; a stuck model needs none.
 */
export const MAX_DESIGN_STEPS = 60;
/** Steps with no change in a row before the turn ends. */
export const MAX_IDLE_STEPS = 3;
/** Idle steps allowed in a row while the plan still owes boards, as a multiple of MAX_IDLE_STEPS. */
export const OWED_IDLE_FACTOR = 4;

/** The provider's stream breaking off part way: the same request may well answer on a second ask. */
const BROKEN_STREAM = /upstream stream ended before completion|stream ended before completion/i;

export type TurnStream = (messages: ChatMessage[], tools: ProviderToolSpec[], signal?: AbortSignal) => AsyncIterable<ChatWithToolsStreamEvent>;

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; name: string; ok: boolean; summary: string }
  /** The whole reply once the turn is over, written with what was really saved. It takes the place of the words streamed so far. */
  | { type: 'reply'; text: string }
  | { type: 'done'; reason: 'answered' | 'steps' | 'stopped' | 'error'; text: string; message?: string; code?: 'no_model' };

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
  /** How many changes have been made so far. A step that does not raise it made no progress. */
  progress?: () => number;
  /** How many boards of the plan are still to be made. While any is owed, a run of idle steps does not end the turn. */
  remaining?: () => number;
  /** Called after each step's tool calls. The caller saves what the step changed; a note it returns is shown to the model. */
  afterStep?: () => Promise<{ note?: string } | void>;
  /** Which tools this turn may use. Repair turns may not add boards. */
  toolFilter?: (name: string) => boolean;
}

export interface TurnResult {
  /** The text the model wrote for the person, across every step. */
  text: string;
  reason: 'answered' | 'steps' | 'stopped' | 'error';
  /** The messages this turn added, so the caller can keep them as history. */
  added: ChatMessage[];
  /** Why the turn ended early, in words for the person, when it did. */
  message?: string;
}

/** The tools in the shape the provider stream takes. */
export function providerTools(filter: (name: string) => boolean = () => true): ProviderToolSpec[] {
  return TOOL_SPECS.filter((t) => filter(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.input }));
}

export async function runDesignTurn(args: TurnArgs): Promise<TurnResult> {
  const emit = args.emit ?? (() => undefined);
  const maxSteps = args.maxSteps ?? MAX_DESIGN_STEPS;
  const added: ChatMessage[] = [{ role: 'user', content: args.user, ...(args.images?.length ? { images: args.images } : {}) }];
  const messages: ChatMessage[] = [{ role: 'system', content: args.system }, ...(args.history ?? []), ...added];
  let said = '';
  const drawn = () => (args.progress?.() ?? 0) > 0;
  let idle = 0;
  let lastSig = '';
  const tools = providerTools(args.toolFilter);

  for (let step = 0; step < maxSteps; step++) {
    if (args.signal?.aborted) return finish('stopped', said, added, emit);
    const before = args.progress?.() ?? 0;
    let turn: AssistantTurn | undefined;
    let failure: string | undefined;
    let fresh = true;
    // A stream that breaks off after boards were drawn is asked once more for this step. A second break ends the turn normally,
    // with the boards already saved as its reply; the reply is built from what was saved.
    for (let ask = 1; ask <= 2; ask += 1) {
      turn = undefined;
      try {
        for await (const event of args.stream(messages, tools, args.signal)) {
          if (event.type === 'text_delta') {
            // A new step's words start a new paragraph; they used to run on from the last step's ("one board each.I've created").
            const delta = fresh && said.trim() ? `\n\n${event.delta.trimStart()}` : event.delta;
            if (event.delta.trim()) fresh = false;
            said += delta;
            emit({ type: 'text', delta });
          } else if (event.type === 'final') {
            turn = event.turn;
          }
        }
        failure = undefined;
        break;
      } catch (err) {
        if (args.signal?.aborted) return finish('stopped', said, added, emit);
        failure = err instanceof Error ? err.message : 'The model did not answer.';
        if (!(drawn() && BROKEN_STREAM.test(failure))) break;
      }
    }
    if (failure !== undefined) {
      if (drawn() && BROKEN_STREAM.test(failure)) return finish('answered', said, added, emit);
      return finish('error', said, added, emit, failure);
    }
    if (args.signal?.aborted) return finish('stopped', said, added, emit);
    if (!turn) return finish('error', said, added, emit, 'The model ended without an answer.');

    // Text the model wrote beside its tool calls is kept: it is what the person reads between the changes.
    const assistant: ChatMessage = { role: 'assistant', content: turn.text, ...(turn.toolCalls.length ? { toolCalls: turn.toolCalls } : {}) };
    messages.push(assistant);
    added.push(assistant);
    // The answer is what the model said last. What it said on the way ("I'll plan five slides") has been read already.
    if (turn.toolCalls.length === 0) return finish('answered', turn.text.trim() || said, added, emit);

    const results = [];
    for (const call of turn.toolCalls) {
      const out = await runTool(call.name, call.input ?? {}, args.port);
      emit({ type: 'tool', name: call.name, ok: !out.isError, summary: (out.shown ?? out.text).split('\n')[0]?.slice(0, 160) ?? '' });
      results.push({ toolCallId: call.id, content: out.text, isError: out.isError === true });
    }
    const toolMessage: ChatMessage = { role: 'tool', content: '', toolResults: results };
    messages.push(toolMessage);
    added.push(toolMessage);

    // The caller saves what this step changed, and may ask the model to redo something in a note.
    const note = await args.afterStep?.();
    if (note?.note) {
      const noteMessage: ChatMessage = { role: 'user', content: note.note };
      messages.push(noteMessage);
      added.push(noteMessage);
    }

    const sig = turn.toolCalls.map((c) => `${c.name}:${JSON.stringify(c.input ?? {})}`).join('|');
    const changed = (args.progress?.() ?? 0) > before;
    idle = changed ? 0 : idle + 1;
    // Refused calls are not finished work: while the plan still owes boards, the turn gets a longer run of idle steps.
    const owed = (args.remaining?.() ?? 0) > 0;
    const idleLimit = owed ? MAX_IDLE_STEPS * OWED_IDLE_FACTOR : MAX_IDLE_STEPS;
    if (idle >= idleLimit || (idle >= 2 && sig === lastSig)) {
      // Boards are saved and none is owed: a model that only looks at its work again is finished, not out of steps.
      // A last step that was refused is unfinished work, so that turn still says where it stopped.
      if (!owed && results.every((r) => !r.isError) && (args.progress?.() ?? 0) > 0) return finish('answered', said, added, emit);
      return finish('steps', said, added, emit, 'The last steps changed nothing, so the turn stopped here.');
    }
    lastSig = sig;
  }
  return finish('steps', said, added, emit, 'The turn reached its step limit before it finished.');
}

function finish(reason: TurnResult['reason'], text: string, added: ChatMessage[], emit: (e: AgentEvent) => void, message?: string): TurnResult {
  emit({ type: 'done', reason, text, ...(message ? { message } : {}) });
  return { text, reason, added, ...(message ? { message } : {}) };
}
