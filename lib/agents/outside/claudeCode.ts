import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { AgentProcess, childEnv, findProgram } from './process';
import type {
  Allowance,
  AllowanceWindow,
  OutsideAgent,
  OutsideOpen,
  OutsideSession,
  OutsideSignal,
  OutsideStatus,
  OutsideTurn,
  OutsideUsage, OutsideAsk } from './types';

/**
 * Claude Code, run as one long-lived `claude -p` child in stream-json mode. The wire shapes come from the installed binary
 * (2.1.304: its control subtypes and message types) and from Goose's and OpenClaw's stream-json clients. Shapes not confirmed
 * live are listed in the report, not guessed here.
 */

const STARTUP_MS = 20_000;
const CONTROL_MS = 15_000;
const AUTH_MS = 15_000;
const USAGE_MS = 30_000;

export interface ClaudeCodeOptions {
  /** The program to run; defaults to `claude` on the PATH. Tests point this at a fake program. */
  command?: string;
  /** Arguments placed before the Claude flags, such as a fake program's script path. */
  prefix?: string[];
}

/** Claude Code refuses to start inside another session, and these describe the one Codoptic itself may have been started from. */
const PARENT_SESSION = ['CLAUDECODE', 'CLAUDE_CODE_'];

/** The flags for one run. Access and readOnly decide the permission mode; nothing else changes what Claude may do. */
export function claudeArgs(open: Pick<OutsideOpen, 'access' | 'model' | 'effort' | 'readOnly' | 'resume'>): string[] {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages'];
  if (open.readOnly) args.push('--permission-mode', 'plan');
  else if (open.access === 'full') args.push('--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions');
  else args.push('--permission-mode', 'auto');
  // Without it Claude Code has no way to ask the person anything, so it leaves out its question tool.
  args.push('--permission-prompt-tool', 'stdio');
  if (open.model) args.push('--model', open.model);
  if (open.effort) args.push('--effort', open.effort);
  if (open.resume) args.push('--resume', open.resume);
  return args;
}

/** Reads only `loggedIn` and `subscriptionType` from `claude auth status --json`; the rest of that output (email, organisation) is dropped. */
export function readClaudeSignIn(text: string): { loggedIn: boolean | null; subscriptionType: string | null } {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return {
      loggedIn: typeof parsed.loggedIn === 'boolean' ? parsed.loggedIn : null,
      subscriptionType: typeof parsed.subscriptionType === 'string' ? parsed.subscriptionType : null,
    };
  } catch {
    return { loggedIn: null, subscriptionType: null };
  }
}

/** Maps the `error` field Claude gives an assistant message to the cause Codoptic acts on. Structured field, never the text. */
export function claudeCause(error: unknown): OutsideTurn['cause'] {
  switch (error) {
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
      return 'signed_out';
    case 'billing_error':
    case 'rate_limit':
      return 'allowance_used';
    case 'overloaded':
    case 'server_error':
      return 'outage';
    default:
      return 'other';
  }
}

const WINDOW_NAMES: Record<string, string> = {
  five_hour: '5 hours',
  seven_day: 'Week',
  seven_day_opus: 'Week (Opus)',
  seven_day_sonnet: 'Week (Sonnet)',
  seven_day_overage_included: 'Week (overage)',
  overage: 'Overage',
};

/** The allowance from a `rate_limit_event` line. Utilisation is a fraction; resetsAt is in seconds. Null when nothing usable is there. */
export function claudeAllowance(info: unknown, plan: string | undefined, readAt: number): Allowance | null {
  if (!info || typeof info !== 'object') return null;
  const data = info as Record<string, unknown>;
  const windows: AllowanceWindow[] = [];
  const unified = data.unifiedWindows as Record<string, { utilization?: unknown; resetsAt?: unknown }> | undefined;
  if (unified && typeof unified === 'object') {
    for (const [key, value] of Object.entries(unified)) {
      if (!value || typeof value.utilization !== 'number') continue;
      windows.push(makeWindow(WINDOW_NAMES[key] ?? key, value.utilization, value.resetsAt));
    }
  }
  if (windows.length === 0 && typeof data.rateLimitType === 'string' && typeof data.utilization === 'number') {
    windows.push(makeWindow(WINDOW_NAMES[data.rateLimitType] ?? data.rateLimitType, data.utilization, data.resetsAt));
  }
  if (windows.length === 0) return null;
  return { ...(plan ? { plan } : {}), windows, readAt };
}

const USAGE_LINE = /^Current (session|week)(?: \(([^)]+)\))?: (\d+(?:\.\d+)?)% used(?: · resets (.+?) \(([^)]+)\))?$/;

/** The allowance from the answer to `/usage`, which is text. A line that reads otherwise is left out, and so is a time in another zone. */
export function readClaudeUsage(out: string, plan: string | undefined, readAt: number): Allowance | null {
  let text: unknown;
  try {
    text = (JSON.parse(out) as { result?: unknown }).result;
  } catch {
    return null;
  }
  if (typeof text !== 'string') return null;
  const windows = text.split('\n').flatMap((line): AllowanceWindow[] => {
    const [, span, part, used, when, zone] = USAGE_LINE.exec(line.trim()) ?? [];
    if (!span || used === undefined) return [];
    const name = span === 'session' ? '5 hours' : !part || part === 'all models' ? 'Week' : `Week (${part})`;
    const resetsAt = when && zone === Intl.DateTimeFormat().resolvedOptions().timeZone ? resetTime(when, readAt) : undefined;
    return [{ name, usedPercent: Math.min(100, Math.round(Number(used))), ...(resetsAt === undefined ? {} : { resetsAt }) }];
  });
  return windows.length ? { ...(plan ? { plan } : {}), windows, readAt } : null;
}

/** "Dec 28 at 12am" or "Jan 3, 2027 at 2:30pm", on this computer's clock. Without a year it is the next such day. */
function resetTime(words: string, now: number): number | undefined {
  const [, month, day, year, hour, minute, half] = /^(\w{3}) (\d{1,2})(?:, (\d{4}))? at (\d{1,2})(?::(\d{2}))?(am|pm)$/.exec(words) ?? [];
  const index = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(month ?? '');
  if (index < 0) return undefined;
  const at = (y: number) => new Date(y, index, Number(day), (Number(hour) % 12) + (half === 'pm' ? 12 : 0), Number(minute ?? 0)).getTime();
  if (year) return at(Number(year));
  const thisYear = new Date(now).getFullYear();
  return at(thisYear) < now - 86_400_000 ? at(thisYear + 1) : at(thisYear);
}

function makeWindow(name: string, utilization: number, resetsAt: unknown): AllowanceWindow {
  const usedPercent = Math.max(0, Math.min(100, Math.round(utilization * 100)));
  return typeof resetsAt === 'number' ? { name, usedPercent, resetsAt: resetsAt * 1000 } : { name, usedPercent };
}

/** Runs the program once with a clean environment and returns its stdout, or null when it cannot be run. */
function runClaude(command: string, args: string[], waitMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { env: childEnv({ without: PARENT_SESSION }), timeout: waitMs, maxBuffer: 1_000_000 },
      (error, stdout) => resolve(error && !stdout ? null : String(stdout)),
    );
  });
}

type Pending = {
  /** The id of the message that began the turn. */
  message: string;
  resolve: (turn: OutsideTurn) => void;
  interrupted: boolean;
  lastText: string;
  cause?: OutsideTurn['cause'];
  errorKind?: unknown;
};

export function createClaudeCodeAgent(options: ClaudeCodeOptions = {}): OutsideAgent {
  const prefix = options.prefix ?? [];
  /** The plan name from the sign-in check; used only to label allowance the stream reports. */
  let plan: string | undefined;

  const resolveCommand = async (): Promise<string | null> => options.command ?? (await findProgram(['claude']));

  return {
    id: 'claude-code',
    name: 'Claude Code',

    async status(): Promise<OutsideStatus> {
      const command = await resolveCommand();
      if (!command) return { installed: false, signedIn: null, signInCommand: 'claude auth login', problem: 'Claude Code is not installed.' };
      const version = await runClaude(command, [...prefix, '--version'], AUTH_MS);
      const signIn = readClaudeSignIn((await runClaude(command, [...prefix, 'auth', 'status', '--json'], AUTH_MS)) ?? '');
      plan = signIn.subscriptionType ?? undefined;
      const signedIn = signIn.loggedIn;
      return {
        installed: true,
        version: version?.trim().split(/\s+/)[0],
        signedIn,
        signInCommand: 'claude auth login',
        ...(signedIn === false ? { problem: 'Sign in to Claude Code first.' } : {}),
      };
    },

    async models(): Promise<Array<{ id: string; name: string }>> {
      const command = await resolveCommand();
      if (!command) return [];
      const child = new ClaudeChild(command, [...prefix, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], process.cwd());
      try {
        const response = (await child.control('initialize', {}, STARTUP_MS)) as { models?: Array<{ value?: unknown; displayName?: unknown }> } | null;
        return (response?.models ?? [])
          .filter((model) => typeof model.value === 'string')
          .map((model) => ({ id: model.value as string, name: typeof model.displayName === 'string' ? model.displayName : (model.value as string) }));
      } catch {
        return [];
      } finally {
        await child.stop();
      }
    },

    // `/usage` is answered by the program itself: no model is called and no conversation is kept.
    async allowance(): Promise<Allowance | null> {
      const command = await resolveCommand();
      if (!command) return null;
      const out = await runClaude(command, [...prefix, '-p', '/usage', '--output-format', 'json', '--no-session-persistence'], USAGE_MS);
      return out ? readClaudeUsage(out, plan, Date.now()) : null;
    },

    async open(input: OutsideOpen): Promise<OutsideSession> {
      const command = await resolveCommand();
      if (!command) throw new Error('Claude Code is not installed.');
      const child = new ClaudeChild(command, [...prefix, ...claudeArgs(input)], input.cwd);
      const session = new ClaudeSession(child, input, () => plan);
      await session.start();
      if (input.signal?.aborted) await session.close();
      else input.signal?.addEventListener('abort', () => void session.close(), { once: true });
      return session;
    },
  };
}

/** One `claude` process with its stdin and stdout, and the control requests the session sends and answers. */
class ClaudeChild {
  readonly process: AgentProcess;
  private seq = 0;
  private waiting = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  onLine: (value: Record<string, unknown>) => void = () => undefined;
  private finished = false;

  constructor(command: string, args: string[], cwd: string) {
    this.process = new AgentProcess({
      command,
      args,
      cwd,
      without: PARENT_SESSION,
      onLine: (value) => this.route(value),
    });
    void this.process.ended.then(() => {
      this.finished = true;
      for (const [, one] of this.waiting) one.reject(new Error(this.process.errors || 'Claude Code stopped.'));
      this.waiting.clear();
    });
  }

  get exited(): boolean {
    return this.finished;
  }

  private route(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const line = value as Record<string, unknown>;
    if (line.type === 'control_response') {
      const response = line.response as { request_id?: unknown; subtype?: unknown; response?: unknown; error?: unknown } | undefined;
      const id = typeof response?.request_id === 'string' ? response.request_id : null;
      const one = id ? this.waiting.get(id) : undefined;
      if (!id || !one) return;
      this.waiting.delete(id);
      if (response?.subtype === 'error') one.reject(new Error(String(response.error ?? 'Claude Code refused a request.')));
      else one.resolve(response?.response ?? null);
      return;
    }
    this.onLine(line);
  }

  /** Sends a control request and resolves with its answer. Rejects when the program refuses it or ends first. */
  control(subtype: string, body: Record<string, unknown>, waitMs = CONTROL_MS): Promise<unknown> {
    const requestId = `req_${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(requestId);
        reject(new Error(`Claude Code did not answer ${subtype}.`));
      }, waitMs);
      this.waiting.set(requestId, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      this.process.write({ type: 'control_request', request_id: requestId, request: { subtype, ...body } });
    });
  }

  /** Answers a request from the program, such as a permission question. */
  respond(requestId: string, response: Record<string, unknown>): void {
    this.process.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
  }

  respondError(requestId: string, error: string): void {
    this.process.write({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error } });
  }

  write(value: unknown): void {
    this.process.write(value);
  }

  async stop(): Promise<void> {
    await this.process.stop();
  }
}

class ClaudeSession implements OutsideSession {
  private sessionId = '';
  private pending: Pending | null = null;
  /** Results still owed by turns that were stopped early; the next result of each belongs to them, not to a newer turn. */
  private owed = 0;
  /** Messages it has not read yet. It repeats each one, by its id, at the moment it reads it. */
  private unread = new Set<string>();
  private asks = new Map<string, { input: Record<string, unknown>; toolUseId: string }>();
  private seenTools = new Set<string>();
  private streamedMessages = new Set<string>();
  private currentMessageId = '';
  private newMessageNext = true;
  /** The model reply being counted. Claude repeats its usage on each content block, so it is sent once, when the reply ends. */
  private reply: { id: string; model?: string; usage: OutsideUsage } | null = null;
  private closed = false;

  constructor(
    private readonly child: ClaudeChild,
    private readonly input: OutsideOpen,
    private readonly planName: () => string | undefined,
  ) {
    child.onLine = (line) => this.onLine(line);
    void child.process.ended.then(() => this.exited());
  }

  async start(): Promise<void> {
    try {
      await this.child.control('initialize', {}, STARTUP_MS);
    } catch (error) {
      await this.child.stop();
      throw new Error(this.child.process.errors || (error instanceof Error ? error.message : 'Claude Code did not start.'));
    }
  }

  send(text: string): Promise<OutsideTurn> {
    if (this.closed || this.child.exited) return Promise.resolve({ end: 'failed', text: 'The Claude Code session has ended.', cause: 'other' });
    if (this.pending) return Promise.reject(new Error('A message is already being answered.'));
    return this.startTurn(text);
  }

  private startTurn(text: string): Promise<OutsideTurn> {
    return new Promise((resolve) => {
      this.pending = { resolve, interrupted: false, lastText: '', message: this.say(text) };
    });
  }

  private say(text: string): string {
    const uuid = randomUUID();
    this.unread.add(uuid);
    this.child.write({ type: 'user', uuid, message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: this.sessionId });
    return uuid;
  }

  /** Read between two steps of the turn. One that comes too late for that starts a turn of its own, which `onResult` waits for. */
  async steer(text: string): Promise<'now' | 'next'> {
    if (!this.pending || this.closed || this.child.exited) return 'next';
    this.say(text);
    return 'now';
  }

  async interrupt(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    pending.interrupted = true;
    // What it had not read may still run as a turn of its own.
    this.owed += this.unread.size ? 2 : 1;
    this.unread.clear();
    this.pending = null;
    this.child.write({ type: 'control_request', request_id: `int_${Date.now()}`, request: { subtype: 'interrupt' } });
    pending.resolve({ end: 'stopped', text: pending.lastText });
  }

  async answer(id: string, answer: { allow: boolean; text?: string }): Promise<void> {
    const ask = this.asks.get(id);
    if (!ask) return;
    this.asks.delete(id);
    if (answer.allow) this.child.respond(id, { behavior: 'allow', updatedInput: ask.input, toolUseID: ask.toolUseId });
    else this.child.respond(id, { behavior: 'deny', message: answer.text?.trim() || 'Refused by the person.' });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const pending = this.pending;
    this.pending = null;
    pending?.resolve({ end: 'stopped', text: pending.lastText });
    await this.child.stop();
  }

  private exited(): void {
    const pending = this.pending;
    this.pending = null;
    this.closed = true;
    this.flushUsage();
    pending?.resolve({
      end: 'failed',
      text: this.child.process.errors || 'Claude Code stopped in the middle of a turn.',
      cause: 'other',
    });
  }

  private emit(signal: OutsideSignal): void {
    this.input.onSignal(signal);
  }

  private onLine(line: Record<string, unknown>): void {
    switch (line.type) {
      case 'system':
        if (line.subtype === 'init' && typeof line.session_id === 'string' && line.session_id !== this.sessionId) {
          this.sessionId = line.session_id;
          this.emit({ type: 'session', id: line.session_id });
        }
        return;
      case 'stream_event':
        this.onStream(line.event as Record<string, unknown> | undefined);
        return;
      case 'assistant':
        this.onAssistant(line.message as Record<string, unknown> | undefined);
        return;
      case 'user':
        if (line.isReplay === true && typeof line.uuid === 'string') this.onRead(line.uuid);
        this.onUser(line.message as Record<string, unknown> | undefined);
        return;
      case 'result':
        this.onResult(line);
        return;
      case 'rate_limit_event':
        this.onRateLimit(line.rate_limit_info);
        return;
      case 'control_request':
        this.onControl(line);
        return;
      default:
        return; // Unknown lines are ignored; a changed shape must not throw.
    }
  }

  private onStream(event: Record<string, unknown> | undefined): void {
    if (!event) return;
    if (event.type === 'message_start') {
      const message = event.message as { id?: unknown } | undefined;
      this.currentMessageId = typeof message?.id === 'string' ? message.id : '';
      this.newMessageNext = true;
      return;
    }
    // The figures on the message itself are from its start; the end of the reply carries the tokens it wrote.
    if (event.type === 'message_delta' && this.reply?.id === this.currentMessageId) {
      this.reply.usage = mergeUsage(this.reply.usage, event.usage);
      return;
    }
    if (event.type !== 'content_block_delta') return;
    const delta = event.delta as { type?: unknown; text?: unknown; thinking?: unknown } | undefined;
    if (delta?.type === 'text_delta' && typeof delta.text === 'string' && this.pending) {
      this.streamedMessages.add(this.currentMessageId);
      this.emit({ type: 'text', text: delta.text, newMessage: this.newMessageNext });
      this.newMessageNext = false;
      this.pending.lastText += delta.text;
    } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
      this.emit({ type: 'reasoning', text: delta.thinking });
    }
  }

  private onAssistant(message: Record<string, unknown> | undefined): void {
    if (!message) return;
    const id = typeof message.id === 'string' ? message.id : '';
    if (this.reply && this.reply.id !== id) this.flushUsage();
    if (!this.reply || this.reply.id !== id) this.reply = { id, usage: {} };
    this.reply.model = typeof message.model === 'string' ? message.model : this.reply.model;
    this.reply.usage = mergeUsage(this.reply.usage, message.usage);
    if (this.pending && typeof message.error === 'string') this.pending.errorKind = message.error;
    const streamed = this.streamedMessages.has(id);
    const content = Array.isArray(message.content) ? (message.content as Array<Record<string, unknown>>) : [];
    for (const block of content) {
      if (block.type === 'text' && typeof block.text === 'string') {
        if (!streamed) {
          this.emit({ type: 'text', text: block.text, newMessage: true });
          if (this.pending) this.pending.lastText = block.text;
        }
      } else if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        if (this.seenTools.has(block.id)) continue;
        this.seenTools.add(block.id);
        this.emit({ type: 'tool_start', id: block.id, tool: block.name, input: (block.input as Record<string, unknown>) ?? {} });
      } else if (block.type === 'thinking' && !streamed && typeof block.thinking === 'string') {
        this.emit({ type: 'reasoning', text: block.thinking });
      }
    }
  }

  private onUser(message: Record<string, unknown> | undefined): void {
    const content = Array.isArray(message?.content) ? (message?.content as Array<Record<string, unknown>>) : [];
    for (const block of content) {
      if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      this.emit({ type: 'tool_end', id: block.tool_use_id, output: toolText(block.content), failed: block.is_error === true });
    }
  }

  private onRead(uuid: string): void {
    this.unread.delete(uuid);
    // Turns run in order: once it reads this turn's message, the ones before it are over.
    if (this.pending?.message === uuid) this.owed = 0;
  }

  private onResult(line: Record<string, unknown>): void {
    this.flushUsage();
    if (this.owed > 0) {
      this.owed--;
      return;
    }
    const pending = this.pending;
    if (!pending) return;
    const failed = line.is_error === true || (typeof line.subtype === 'string' && line.subtype.startsWith('error'));
    this.unread.delete(pending.message);
    // A message sent as the turn ended is still to be answered, so for the caller the turn goes on.
    if (!failed && this.unread.size) return;
    this.unread.clear();
    this.pending = null;
    const reported = typeof line.result === 'string' ? line.result : '';
    const errors = Array.isArray(line.errors) ? line.errors.filter((item): item is string => typeof item === 'string').join('; ') : '';
    if (pending.interrupted) pending.resolve({ end: 'stopped', text: pending.lastText });
    else if (failed) {
      pending.resolve({
        end: 'failed',
        text: reported || errors || pending.lastText || 'Claude Code could not finish.',
        cause: claudeCause(pending.errorKind),
      });
    } else pending.resolve({ end: 'done', text: reported || pending.lastText });
  }

  private onRateLimit(info: unknown): void {
    const allowance = claudeAllowance(info, this.planName(), Date.now());
    if (allowance) this.emit({ type: 'allowance', allowance });
  }

  private onControl(line: Record<string, unknown>): void {
    const requestId = typeof line.request_id === 'string' ? line.request_id : '';
    const request = line.request as Record<string, unknown> | undefined;
    if (!requestId) return;
    if (request?.subtype === 'can_use_tool' && typeof request.tool_name === 'string') {
      const input = (request.input as Record<string, unknown>) ?? {};
      const toolUseId = typeof request.tool_use_id === 'string' ? request.tool_use_id : '';
      const questions = request.tool_name === 'AskUserQuestion' ? readQuestions(input.questions) : [];
      if (questions.length) {
        this.asks.set(requestId, { input, toolUseId });
        this.emit({ type: 'ask', ask: { id: requestId, kind: 'question', title: questions[0]!.question, questions } });
        return;
      }
      this.asks.set(requestId, { input, toolUseId });
      this.emit({
        type: 'ask',
        ask: {
          id: requestId,
          kind: 'permission',
          title: `Allow ${request.tool_name}?`,
          detail: typeof request.description === 'string' ? request.description : JSON.stringify(input).slice(0, 500),
        },
      });
      return;
    }
    // Anything else would otherwise leave the program waiting for an answer.
    this.child.respondError(requestId, 'Not supported by Codoptic.');
  }

  private flushUsage(): void {
    const reply = this.reply;
    this.reply = null;
    if (!reply || Object.keys(reply.usage).length === 0) return;
    this.emit({ type: 'usage', usage: { ...reply.usage, ...(reply.model ? { model: reply.model } : {}) } });
  }
}

/**
 * The usage of one model reply. Claude's `input_tokens` leaves out cached input, so the cache reads and writes are added back:
 * `inputTokens` then includes everything sent, and `cachedTokens` is the part that came from the cache. Taken as the largest
 * value seen, since each block repeats the reply's usage. No money figure: the plan is not billed per token.
 */
function mergeUsage(current: OutsideUsage, raw: unknown): OutsideUsage {
  if (!raw || typeof raw !== 'object') return current;
  const usage = raw as Record<string, unknown>;
  const num = (value: unknown) => (typeof value === 'number' ? value : 0);
  const cacheRead = num(usage.cache_read_input_tokens);
  const input = num(usage.input_tokens) + num(usage.cache_creation_input_tokens) + cacheRead;
  const output = num(usage.output_tokens);
  return {
    ...current,
    inputTokens: Math.max(current.inputTokens ?? 0, input),
    outputTokens: Math.max(current.outputTokens ?? 0, output),
    cachedTokens: Math.max(current.cachedTokens ?? 0, cacheRead),
  };
}

/** The questions of its question tool, leaving out what is not one. */
function readQuestions(raw: unknown): NonNullable<OutsideAsk['questions']> {
  return (Array.isArray(raw) ? (raw as Array<Record<string, unknown> | null>) : []).flatMap((item) => {
    if (typeof item?.question !== 'string') return [];
    const options = (Array.isArray(item.options) ? (item.options as Array<Record<string, unknown> | null>) : []).flatMap((option) =>
      typeof option?.label === 'string' ? [{ label: option.label, ...(typeof option.description === 'string' ? { description: option.description } : {}) }] : []);
    return [{ question: item.question, options, ...(typeof item.header === 'string' ? { header: item.header } : {}), ...(item.multiSelect === true ? { allowMultiple: true } : {}) }];
  });
}

function toolText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => String((part as { text?: unknown }).text ?? '')).join('');
  return '';
}

export const claudeCode: OutsideAgent = createClaudeCodeAgent();
