import os from 'node:os';
import path from 'node:path';
import { processShared } from '@/lib/processShared';
import { AgentProcess, askProgram, findProgram } from './process';
import type {
  Allowance,
  OutsideAccess,
  OutsideAgent,
  OutsideAsk,
  OutsideOpen,
  OutsideSession,
  OutsideStatus,
  OutsideTurn,
  OutsideUsage,
} from './types';

/**
 * Antigravity CLI (`agy`) run in print mode with stream-json in and out. The program's stream format is not documented:
 * every shape here is read defensively, unknown lines are ignored, and the list of shapes still to check live is in the
 * report that accompanies this file.
 */

/** How the program is started. Tests point this at a fake program; the person's copy is found on the PATH. */
export interface AntigravityProgram {
  command: string;
  /** Arguments that go before agy's own, such as a script path for a fake program. */
  lead: string[];
}

/**
 * Print mode has no flag for another profile folder, and two agy processes on one profile cancel each other's turns
 * (T3 Code issue #43012). So one live session per profile at a time. The sign-in is never read or copied.
 */
const profilesInUse = processShared('outside.antigravity.profilesInUse', () => new Set<string>());
const PROFILE = path.join(os.homedir(), '.gemini');

type Json = Record<string, unknown>;
const isObj = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const firstStr = (...values: unknown[]) => values.map(str).find((value) => value !== undefined);
const firstNum = (...values: unknown[]) => values.map(num).find((value) => value !== undefined);

const TEXT = new Set(['text', 'text_delta', 'message_delta', 'assistant_text', 'content_delta']);
const THINKING = new Set(['thinking', 'thinking_delta', 'reasoning', 'reasoning_delta', 'thought']);
const TOOL_START = new Set(['tool_use', 'tool_call', 'tool_start', 'tool_call_start']);
const TOOL_END = new Set(['tool_result', 'tool_end', 'tool_call_end', 'tool_output', 'tool_call_result']);
const ASK = new Set(['permission_request', 'file_permission_request', 'tool_permission_request', 'ask_user', 'ask_question', 'question']);
const END = new Set(['result', 'turn_complete', 'turn_end', 'turn_completed', 'turn.completed', 'end_turn']);
const ERROR = new Set(['error', 'turn_error', 'turn_failed']);
/** Message containers: their content blocks are read one by one. */
const MESSAGE = new Set(['assistant', 'user', 'message']);

export function usageOf(value: Json): { usage: OutsideUsage; key: string } | undefined {
  const raw = [value.usage, value.usage_metadata, value.usageMetadata, isObj(value.message) ? value.message.usage : undefined].find(isObj);
  if (!raw) return undefined;
  const usage: OutsideUsage = {};
  const inputTokens = firstNum(raw.input_tokens, raw.inputTokens, raw.prompt_token_count, raw.promptTokenCount);
  const outputTokens = firstNum(raw.output_tokens, raw.outputTokens, raw.candidates_token_count, raw.candidatesTokenCount);
  const cachedTokens = firstNum(raw.cache_read_input_tokens, raw.cacheReadInputTokens, raw.cached_content_token_count, raw.cachedContentTokenCount);
  if (inputTokens !== undefined) usage.inputTokens = inputTokens;
  if (outputTokens !== undefined) usage.outputTokens = outputTokens;
  if (cachedTokens !== undefined) usage.cachedTokens = cachedTokens;
  if (inputTokens === undefined && outputTokens === undefined && cachedTokens === undefined) return undefined;
  const model = firstStr(value.model, isObj(value.message) ? value.message.model : undefined);
  if (model) usage.model = model;
  // Only a cost the program itself names as the total spend; nothing is estimated here.
  const usd = firstNum(value.total_cost_usd, value.cost_usd, raw.total_cost_usd, raw.cost_usd);
  if (usd !== undefined) usage.usd = usd;
  // One message or step reports its own usage; a repeat under the same id replaces the earlier figure, never adds to it.
  const key = firstStr(value.message_id, value.messageId, isObj(value.message) ? value.message.id : undefined, value.turn_id, value.turnId, value.request_id, value.id) ?? '';
  return { usage, key };
}

/** Adds the per-message figures of one turn into one usage record. */
export function sumUsage(parts: OutsideUsage[]): OutsideUsage | undefined {
  const total: OutsideUsage = {};
  const add = (field: 'inputTokens' | 'outputTokens' | 'cachedTokens' | 'usd', value: number | undefined) => {
    if (value !== undefined) total[field] = (total[field] ?? 0) + value;
  };
  for (const part of parts) {
    add('inputTokens', part.inputTokens);
    add('outputTokens', part.outputTokens);
    add('cachedTokens', part.cachedTokens);
    add('usd', part.usd);
    total.model ??= part.model;
  }
  return total.inputTokens === undefined && total.outputTokens === undefined && total.cachedTokens === undefined ? undefined : total;
}

/** Only the structured fields decide the cause; words in an error text are never matched. */
function causeOf(value: Json): OutsideTurn['cause'] {
  const error = isObj(value.error) ? value.error : undefined;
  const status = firstNum(error?.status, error?.code, value.status_code, value.statusCode);
  const kind = firstStr(error?.type, error?.code, value.error_type, value.errorType) ?? '';
  if (status === 401 || status === 403 || kind === 'unauthenticated' || kind === 'signed_out') return 'signed_out';
  if (status === 429 || kind === 'quota_exceeded' || kind === 'rate_limited' || kind === 'allowance_used') return 'allowance_used';
  if ((status !== undefined && status >= 500) || kind === 'unavailable' || kind === 'overloaded') return 'outage';
  return undefined;
}

interface Turn {
  /** The words of the message being written, for the last-message text. */
  message: string;
  usage: Array<{ usage: OutsideUsage; key: string }>;
  /** Set when the program's own end line carries a total for the turn. */
  total?: OutsideUsage;
  settled: boolean;
  resolve: (outcome: OutsideTurn) => void;
  promise: Promise<OutsideTurn>;
}

function newTurn(): Turn {
  let resolve: (outcome: OutsideTurn) => void = () => undefined;
  const promise = new Promise<OutsideTurn>((done) => (resolve = done));
  return { message: '', usage: [], settled: false, resolve, promise };
}

class AntigravitySession implements OutsideSession {
  private proc: AgentProcess | undefined;
  private conversation: string | undefined;
  private turn: Turn | undefined;
  private readonly queue: string[] = [];
  private readonly asks = new Map<string, OutsideAsk['kind']>();
  private askCount = 0;
  private closed = false;

  constructor(
    private readonly program: AntigravityProgram,
    private readonly input: OutsideOpen,
  ) {
    this.conversation = input.resume;
    if (input.resume) input.onSignal({ type: 'session', id: input.resume });
    input.signal?.addEventListener('abort', () => void this.interrupt(), { once: true });
  }

  async send(text: string): Promise<OutsideTurn> {
    if (this.closed) throw new Error('This Antigravity session is closed.');
    if (this.turn) throw new Error('A turn is already running. Use steer to add to it.');
    return this.run(text);
  }

  async steer(text: string): Promise<'now' | 'next'> {
    if (this.closed) throw new Error('This Antigravity session is closed.');
    if (!this.turn) throw new Error('Nothing is running. Send the message instead.');
    // Print mode has no documented way to add to a running turn, so the message waits for the turn to end.
    this.queue.push(text);
    return 'next';
  }

  async interrupt(): Promise<void> {
    const turn = this.turn;
    const proc = this.proc;
    this.proc = undefined;
    if (turn) this.finish('stopped', turn.message);
    // The turn ends now; the process goes with its group, and the conversation resumes on the next send.
    await proc?.stop();
  }

  async answer(id: string, answer: { allow: boolean; text?: string }): Promise<void> {
    const kind = this.asks.get(id);
    if (!kind) throw new Error('No open question with that id.');
    if (!this.proc) throw new Error('The program is not running any more.');
    this.asks.delete(id);
    // The reply shape is not documented; this is the one unconfirmed write in the adapter (see the report).
    this.proc.write(
      kind === 'permission'
        ? { type: 'permission_response', id, allow: answer.allow, message: answer.text }
        : { type: 'answer', id, cancelled: !answer.allow, text: answer.allow ? answer.text ?? '' : undefined },
    );
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.queue.length = 0;
    const proc = this.proc;
    this.proc = undefined;
    if (this.turn) this.finish('stopped', this.turn.message);
    profilesInUse.delete(PROFILE);
    await proc?.stop();
  }

  private async run(text: string): Promise<OutsideTurn> {
    const turn = newTurn();
    this.turn = turn;
    try {
      this.ensureProcess().write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    } catch (error) {
      this.finish('failed', error instanceof Error ? error.message : String(error));
    }
    return turn.promise;
  }

  private ensureProcess(): AgentProcess {
    if (this.proc) return this.proc;
    const { input } = this;
    const args = [
      ...this.program.lead,
      '-p=',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      ...accessArgs(input.access, input.readOnly),
      ...(input.model ? ['--model', input.model] : []),
      ...(input.effort ? ['--effort', input.effort] : []),
      ...(this.conversation ? ['--conversation', this.conversation] : []),
    ];
    let proc: AgentProcess;
    proc = new AgentProcess({
      command: this.program.command,
      args,
      cwd: input.cwd,
      onLine: (value) => {
        if (this.proc === proc) this.receive(value);
      },
    });
    this.proc = proc;
    void proc.ended.then(() => {
      // Ended by us (interrupt, close) is already settled; ended by itself in the middle of a turn is a failure.
      if (this.proc !== proc) return;
      this.proc = undefined;
      const said = proc.errors.split('\n').slice(-3).join('\n').trim();
      this.finish('failed', said ? `Antigravity stopped: ${said}` : 'Antigravity stopped during the turn.');
    });
    return proc;
  }

  private receive(value: unknown): void {
    try {
      this.handle(value);
    } catch {
      // A line of a shape not handled here must never end the session.
    }
  }

  private handle(value: unknown): void {
    if (!isObj(value)) return;
    const type = firstStr(value.type, value.event, value.kind) ?? '';
    // The first conversation id is the session. Later ids may belong to sub-conversations, so they are never taken.
    if (!this.conversation) {
      const id = firstStr(value.conversation_id, value.conversationId, value.session_id, value.sessionId);
      if (id) {
        this.conversation = id;
        this.input.onSignal({ type: 'session', id });
      }
    }
    const turn = this.turn;
    if (turn) {
      const usage = usageOf(value);
      if (usage) {
        if (END.has(type)) turn.total = usage.usage;
        else turn.usage.push(usage);
      }
    }
    if (ASK.has(type)) return this.onAsk(type, value);
    if (ERROR.has(type)) return this.finish('failed', firstStr(value.message, value.error_message, isObj(value.error) ? value.error.message : undefined) ?? 'Antigravity reported an error.', causeOf(value));
    if (END.has(type)) {
      const failed = value.is_error === true || value.subtype === 'error' || value.status === 'error' || value.status === 'failed';
      const words = firstStr(value.result, value.message_text, value.text) ?? turn?.message ?? '';
      if (failed) return this.finish('failed', words || 'Antigravity ended the turn with an error.', causeOf(value));
      return this.finish('done', words);
    }
    if (TEXT.has(type)) return this.text(firstStr(value.text, value.delta, typeof value.content === 'string' ? value.content : undefined), value.new_message === true);
    if (THINKING.has(type)) {
      const text = firstStr(value.text, value.thinking, value.delta);
      if (text) this.input.onSignal({ type: 'reasoning', text });
      return;
    }
    if (TOOL_START.has(type)) {
      this.input.onSignal({ type: 'tool_start', id: firstStr(value.id, value.tool_use_id, value.call_id) ?? '', tool: firstStr(value.name, value.tool, value.tool_name) ?? 'tool', input: isObj(value.input) ? value.input : {} });
      return;
    }
    if (TOOL_END.has(type)) return this.toolEnd(value);
    if (MESSAGE.has(type) && isObj(value.message) && Array.isArray(value.message.content)) return this.blocks(value.message.content, type, value.message.role);
  }

  private blocks(content: unknown[], type: string, role: unknown): void {
    const fromUser = (firstStr(role) ?? type) === 'user';
    for (const block of content) {
      if (!isObj(block)) continue;
      const kind = str(block.type);
      if (kind === 'text' && !fromUser) this.text(str(block.text), false);
      else if (kind === 'thinking' || kind === 'reasoning') this.input.onSignal({ type: 'reasoning', text: str(block.thinking) ?? str(block.text) ?? '' });
      else if (kind === 'tool_use') this.input.onSignal({ type: 'tool_start', id: str(block.id) ?? '', tool: str(block.name) ?? 'tool', input: isObj(block.input) ? block.input : {} });
      else if (kind === 'tool_result') this.toolEnd(block);
    }
  }

  private text(text: string | undefined, newMessage: boolean): void {
    if (!text) return;
    const turn = this.turn;
    if (turn) turn.message = newMessage ? text : `${turn.message}${text}`;
    this.input.onSignal({ type: 'text', text, ...(newMessage ? { newMessage: true } : {}) });
  }

  private toolEnd(value: Json): void {
    const raw = value.output ?? value.content ?? value.result;
    const output = typeof raw === 'string' ? raw : raw === undefined ? '' : JSON.stringify(raw);
    this.input.onSignal({ type: 'tool_end', id: firstStr(value.id, value.tool_use_id, value.call_id) ?? '', output, failed: value.is_error === true || value.failed === true });
  }

  private onAsk(type: string, value: Json): void {
    const id = firstStr(value.id, value.request_id, value.requestId) ?? `ask-${++this.askCount}`;
    const kind: OutsideAsk['kind'] = type === 'ask_user' || type === 'ask_question' || type === 'question' ? 'question' : 'permission';
    this.asks.set(id, kind);
    const options = Array.isArray(value.options) ? value.options.filter((option): option is string => typeof option === 'string') : undefined;
    this.input.onSignal({
      type: 'ask',
      ask: {
        id,
        kind,
        title: firstStr(value.title, value.action, value.tool, value.tool_name) ?? (kind === 'question' ? 'Question' : 'Permission needed'),
        detail: firstStr(value.command, value.path, value.question, value.message, value.detail),
        ...(options?.length ? { options } : {}),
      },
    });
  }

  private finish(end: OutsideTurn['end'], text: string, cause?: OutsideTurn['cause']): void {
    const turn = this.turn;
    if (!turn || turn.settled) return;
    turn.settled = true;
    this.turn = undefined;
    // One usage record per reply: the program's own total when it sent one, otherwise each message counted once.
    const usage = turn.total ? turn.total : sumUsage(latestPerKey(turn.usage));
    const model = usage?.model ?? this.input.model;
    if (usage) this.input.onSignal({ type: 'usage', usage: model ? { ...usage, model } : usage });
    turn.resolve({ end, text, ...(cause ? { cause } : {}) });
    const next = this.queue.shift();
    if (next !== undefined && !this.closed) void this.run(next).catch(() => undefined);
  }
}

function latestPerKey(entries: Array<{ usage: OutsideUsage; key: string }>): OutsideUsage[] {
  const byKey = new Map<string, OutsideUsage>();
  for (const entry of entries) byKey.set(entry.key, entry.usage);
  return [...byKey.values()];
}

export function accessArgs(access: OutsideAccess, readOnly?: boolean): string[] {
  if (readOnly) return ['--mode', 'plan'];
  return access === 'full' ? ['--dangerously-skip-permissions'] : ['--mode', 'auto', '--sandbox'];
}

/** The antigravity adapter. `program` is for tests; by default the `agy` on the PATH is used. */
export function antigravityAgent(program?: AntigravityProgram): OutsideAgent {
  const resolve = async (): Promise<AntigravityProgram | null> => {
    if (program) return program;
    const command = await findProgram(['agy']);
    return command ? { command, lead: [] } : null;
  };
  const notInstalled = (): OutsideStatus => ({ installed: false, signedIn: null, problem: 'The Antigravity CLI (agy) is not installed.', signInCommand: 'agy login' });

  return {
    id: 'antigravity',
    name: 'Antigravity',

    async status(): Promise<OutsideStatus> {
      const found = await resolve();
      if (!found) return notInstalled();
      const version = (await askProgram(found.command, [...found.lead, '--version'])).out.trim().split('\n')[0] || undefined;
      // Exit 0: signed in. Exit 1: signed out, but only from a program that answered its version: a crash also exits 1.
      // Nothing printed is read or kept.
      const check = version ? await askProgram(found.command, [...found.lead, 'login', '--status']) : undefined;
      const signedIn = check?.code === 0 ? true : check?.code === 1 ? false : null;
      return {
        installed: true,
        version,
        signedIn,
        signInCommand: 'agy login',
        ...(signedIn === false ? { problem: 'Not signed in to Antigravity. Run agy login in a terminal.' } : {}),
      };
    },

    async models(): Promise<Array<{ id: string; name: string }>> {
      const found = await resolve();
      if (!found) return [];
      const listed = await askProgram(found.command, [...found.lead, 'models'], 30_000);
      if (listed.code !== 0) return [];
      return listed.out
        .split('\n')
        .map((line) => line.split('\t'))
        .flatMap((parts) => {
          const [id, label = ''] = parts;
          return id && /^[\w.-]+$/.test(id) && parts.length >= 2 ? [{ id, name: label.trim() || id }] : [];
        });
    },

    /**
     * Null: no read of the plan's allowance is used. `agy usage` runs `/usage` as a print-mode turn, which creates a
     * conversation and spends tokens, so it is not called from here. A quota read that does not run a turn is still to be found.
     */
    async allowance(): Promise<Allowance | null> {
      return null;
    },

    async open(input: OutsideOpen): Promise<OutsideSession> {
      const found = await resolve();
      if (!found) throw new Error('The Antigravity CLI (agy) is not installed.');
      if (profilesInUse.has(PROFILE)) throw new Error('Another Antigravity session is already running on this profile. Finish it first.');
      profilesInUse.add(PROFILE);
      try {
        return new AntigravitySession(found, input);
      } catch (error) {
        profilesInUse.delete(PROFILE);
        throw error;
      }
    },
  };
}

export const antigravity: OutsideAgent = antigravityAgent();
