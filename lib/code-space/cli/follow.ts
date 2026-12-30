/**
 * `codoptic follow <run>`: the run's events as readable lines, until it ends. A dropped stream is resumed from the last
 * event it had (the server replays from there), so a sleeping laptop or a restarted server does not lose the place.
 * Ctrl-C only stops following; the run keeps going, and the message says so.
 *
 * The event names and the question parser are exec.ts's; the ending and its exit code follow exec.ts's table.
 * Text from the run is stripped of terminal control sequences before it is written.
 */
import { EXIT, INTERNAL_STEPS, normaliseQuestions, readSse, type AskedQuestion } from './exec';
import { RunCommandError, type RunClient } from './runClient';
import { clip, stripControl, type Style } from './terminalSafe';
import { shortRunId } from './runsView';
import { approvalHoldsRun, untrustedKind } from '../approvalKinds';

const TERMINAL = new Set(['run.completed', 'run.failed', 'run.cancelled', 'run.paused']);
const MAX_ATTEMPTS = 5;

export interface FollowIO {
  /** Standard output: the run's words and events. */
  write(text: string): void;
  /** Standard error: reconnects and the notes about following itself. */
  note(text: string): void;
  style: Style;
  /** A person is at a terminal and can type a line: approvals and questions are answered there. */
  interactive: boolean;
}

export interface FollowOptions {
  client: RunClient;
  runId: string;
  io: FollowIO;
  /** Aborted by Ctrl-C. */
  signal: AbortSignal;
  /** Lines the person types, when they can type. */
  lines?: AsyncIterable<string>;
  sleep: (ms: number) => Promise<void>;
  maxAttempts?: number;
}

export interface FollowResult {
  exitCode: number;
  message: string;
}

/** A stored event as the run stream sends it: a dotted type, a payload, and the stream id it came with. */
export interface StoredEvent {
  type: string;
  payload?: Record<string, unknown>;
  sseId?: string;
}

interface Pending {
  tool: string;
  input: string;
  atMac: boolean;
}

/** What following has learned so far: where to resume, what waits for a person, and how the run ended. */
export class FollowState {
  lastId?: string;
  terminal = '';
  terminalMessage = '';
  questions: AskedQuestion[] = [];
  readonly approvals = new Map<string, Pending>();
  lastApprovalId = '';
  /** True once a text delta arrived for the message in progress, so its final text is not printed twice. */
  streamedText = false;
  /** Set by a `/stop` line: the next `y` stops the run. */
  stopAsked = false;
}

const brief = (value: unknown, max: number): string => {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return clip(value, max);
  const record = value as Record<string, unknown>;
  const picked = record.command ?? record.path ?? record.file ?? record.url ?? record.query ?? record.name;
  return clip(typeof picked === 'string' ? picked : (JSON.stringify(value) ?? ''), max);
};

const text = (value: unknown): string => (typeof value === 'string' ? stripControl(value) : '');

/** Writes the lines for one stored event, and records what it means for the approvals, questions and ending. */
export function renderEvent(event: StoredEvent, state: FollowState, io: FollowIO, shortId: string): void {
  const { style } = io;
  const payload = event.payload ?? {};
  const say = (line: string) => io.write(`${line}\n`);
  switch (event.type) {
    case 'message.assistant.delta': {
      const delta = text(payload.text);
      if (delta) {
        state.streamedText = true;
        io.write(delta);
      }
      return;
    }
    case 'message.assistant.completed': {
      const content = text(payload.content).trim();
      if (!state.streamedText && content) say(content);
      else say('');
      state.streamedText = false;
      return;
    }
    case 'tool.started': {
      const tool = text(payload.tool);
      if (!tool || INTERNAL_STEPS.has(tool)) return;
      if (tool === 'ask_clarifying_questions') {
        state.questions = normaliseQuestions((payload.input as { questions?: unknown } | undefined)?.questions);
        state.questions.forEach((item, index) => {
          say(style.yellow(`Question ${index + 1}: ${stripControl(item.question)}`));
          item.options.forEach((option, number) => say(`  ${number + 1}. ${stripControl(option.label)}${option.description ? style.dim(` — ${clip(option.description, 120)}`) : ''}`));
        });
        if (state.questions.length) say(style.dim(`Answer with: codoptic answer ${shortId} "<number or words>"`));
        return;
      }
      say(style.dim(`  → ${tool}${payload.input !== undefined ? ` ${brief(payload.input, 120)}` : ''}`));
      return;
    }
    case 'tool.completed': {
      const tool = text(payload.tool);
      if (tool && !INTERNAL_STEPS.has(tool) && tool !== 'ask_clarifying_questions') say(style.dim(`  ✓ ${tool}`));
      return;
    }
    case 'tool.failed': {
      const tool = text(payload.tool);
      if (tool && !INTERNAL_STEPS.has(tool)) say(style.red(`  ✗ ${tool}${payload.error ? `: ${clip(text(payload.error), 160)}` : ''}`));
      return;
    }
    case 'tool.approval.required': {
      const tool = text(payload.tool);
      const id = text(payload.toolCallId);
      if (untrustedKind(tool) || !approvalHoldsRun(tool, id)) return;
      const pending: Pending = { tool, input: brief(payload.input, 300), atMac: Boolean(payload.setup) };
      state.approvals.set(id, pending);
      state.lastApprovalId = id;
      say(style.yellow(`Waiting for you: ${tool.replace(/_/g, ' ')}${payload.reason ? ` — ${clip(text(payload.reason), 200)}` : ''}`));
      if (pending.input) say(`  ${pending.input}`);
      if (pending.atMac) say(style.yellow('  Set this up on your Mac in Code. From here you can only decline it.'));
      else if (io.interactive) say(style.dim('  Type y to approve once, n to decline, or a message to the run.'));
      else say(style.dim(`  Approve with: codoptic approve ${shortId} ${id}`));
      return;
    }
    case 'tool.approved':
    case 'tool.rejected':
    case 'tool.approval.timeout': {
      state.approvals.delete(text(payload.toolCallId));
      say(style.dim(event.type === 'tool.approved' ? 'Approved.' : event.type === 'tool.rejected' ? 'Declined.' : 'The approval timed out.'));
      return;
    }
    case 'user.steering': {
      const message = payload.text ?? (payload.message as { text?: unknown } | undefined)?.text;
      if (typeof message === 'string' && message.trim()) say(style.cyan(`› you: ${clip(message, 300)}`));
      return;
    }
    case 'validation.completed':
    case 'validation.failed': {
      const command = text(payload.command);
      if (command) say(style.dim(`  checks: ${clip(command, 120)} — ${clip(text(payload.status) || event.type.slice(11), 40)}`));
      return;
    }
    case 'run.completed': {
      state.terminal = event.type;
      const summary = text(payload.summary).trim();
      state.terminalMessage = summary ? clip(summary, 400) : '';
      return;
    }
    case 'run.failed':
      state.terminal = event.type;
      state.terminalMessage = clip(text(payload.error) || text(payload.message) || 'The run failed.', 400);
      return;
    case 'run.cancelled':
    case 'run.paused':
      state.terminal = event.type;
      state.terminalMessage = event.type === 'run.paused' ? 'The run paused.' : 'The run was stopped.';
      return;
    default:
      return;
  }
}

/** The exit code and the closing line for a finished run, on exec.ts's table. */
export function outcomeOf(state: FollowState, shortId: string): FollowResult {
  switch (state.terminal) {
    case 'run.completed':
      if (state.questions.length) return { exitCode: EXIT.question, message: `The run stopped to ask. Answer with: codoptic answer ${shortId} "<number or words>"` };
      return { exitCode: EXIT.ok, message: state.terminalMessage ? `Done. ${state.terminalMessage}` : 'Done.' };
    case 'run.cancelled':
      return { exitCode: EXIT.cancelled, message: state.terminalMessage || 'The run was stopped.' };
    case 'run.paused':
      return { exitCode: EXIT.failed, message: state.terminalMessage };
    default:
      return { exitCode: EXIT.failed, message: state.terminalMessage || 'The run failed.' };
  }
}

/**
 * Applies one line the person typed while the run is followed. y or n answer a waiting approval (approve once, or decline);
 * a list of numbers answers the questions; `/stop` then y stops the run; anything else goes to the run as a queued message.
 */
export async function handleTypedLine(line: string, state: FollowState, client: RunClient, runId: string, io: FollowIO): Promise<void> {
  const word = line.trim();
  if (!word) return;
  const pendingId = state.approvals.has(state.lastApprovalId) ? state.lastApprovalId : '';
  if (state.stopAsked) {
    state.stopAsked = false;
    if (/^y(es)?$/i.test(word)) {
      await client.cancel(runId);
      io.note('Stop sent. The run ends when it has written its last event.\n');
    } else io.note('The run keeps going.\n');
    return;
  }
  if (pendingId && /^y(es)?$/i.test(word)) {
    if (state.approvals.get(pendingId)!.atMac) return io.note('This has to be set up on your Mac in Code. From here you can only decline it.\n');
    await client.decide(pendingId, { approve: true, scope: 'once' });
    return;
  }
  if (pendingId && /^n(o)?$/i.test(word)) {
    await client.decide(pendingId, { approve: false, reason: 'The person declined this step from the terminal. Find another way, or say in your final reply what was not done.' });
    return;
  }
  if (word === '/stop') {
    state.stopAsked = true;
    return io.note('Type y to stop the run now. Anything else keeps it going.\n');
  }
  if (state.questions.length && /^\d+(\s+\d+)*$/.test(word)) {
    const picks = word.split(/\s+/).map(Number);
    const answer = state.questions
      .map((item, index) => item.options[(picks[index] ?? 0) - 1]?.label ?? '')
      .filter(Boolean)
      .join('; ');
    if (answer) {
      const reply = await client.steer(runId, answer, 'queue');
      io.note(`Answered: ${clip(answer, 120)}${reply.waitingForApproval ? ' (it reads this after the approval)' : ''}\n`);
      state.questions = [];
      return;
    }
  }
  const reply = await client.steer(runId, word, 'queue');
  io.note(`Queued for the run${reply.waitingForApproval ? ', after the approval waiting for you' : ''}.\n`);
}

/** Follows the run until it ends, reconnecting after a drop. Resolves with the exit code and the closing line. */
export async function followRun(options: FollowOptions): Promise<FollowResult> {
  const { client, runId, io, signal, sleep } = options;
  const shortId = shortRunId(runId);
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const state = new FollowState();
  const leave = (): FollowResult => ({ exitCode: EXIT.cancelled, message: `Stopped following. The run keeps going. Follow it again with: codoptic follow ${shortId}` });
  if (options.lines) {
    // Typed lines run beside the stream. A failure to send one is a note, never the end of following.
    void (async () => {
      for await (const line of options.lines!) {
        if (signal.aborted) break;
        await handleTypedLine(line, state, client, runId, io).catch((error: unknown) => io.note(`${error instanceof Error ? error.message : String(error)}\n`));
      }
    })();
  }
  let attempt = 0;
  for (;;) {
    if (signal.aborted) return leave();
    let gotEvent = false;
    try {
      const response = await client.stream(runId, state.lastId, signal);
      for await (const event of readSse(response.body!)) {
        gotEvent = true;
        if (typeof event.sseId === 'string' && event.sseId) state.lastId = event.sseId;
        renderEvent(event as unknown as StoredEvent, state, io, shortId);
        if (TERMINAL.has(event.type)) return outcomeOf(state, shortId);
        if (!io.interactive && state.approvals.size) {
          const [id, pending] = [...state.approvals.entries()].at(-1)!;
          return { exitCode: EXIT.approval, message: `The run waits for an approval (${clip(pending.tool, 60)}). Approve with: codoptic approve ${shortId} ${id} --yes, or decline with: codoptic decline ${shortId} ${id}` };
        }
      }
    } catch (error) {
      if (signal.aborted) return leave();
      // A refusal from the server (not found, forbidden) will not change by waiting; only a dropped connection is retried.
      if (error instanceof RunCommandError && error.exitCode !== EXIT.connection) throw error;
      if (!(error instanceof RunCommandError) && !(error instanceof TypeError)) throw error;
    }
    if (signal.aborted) return leave();
    attempt = gotEvent ? 1 : attempt + 1;
    if (attempt >= maxAttempts) {
      throw new RunCommandError(`The connection dropped and did not come back. The run may still be going: follow it again with codoptic follow ${shortId}.`, EXIT.connection);
    }
    io.note(`Lost the connection. Reconnecting (${attempt} of ${maxAttempts - 1})…\n`);
    await sleep(Math.min(8000, 500 * 2 ** attempt));
  }
}
