import { promises as fs } from 'node:fs';
import path from 'node:path';
import { projectStateBase } from '@/lib/code-space/projectStateDir';
import type { AcpProgram } from './acpPrograms';
import { AgentProcess, askProgram, findProgram } from './process';
import { todoList, type Allowance, type OutsideAgent, type OutsideAgentId, type OutsideAsk, type OutsideOpen, type OutsideSession, type OutsideStatus, type OutsideTurn } from './types';

/**
 * One adapter for every agent that speaks the Agent Client Protocol: JSON-RPC 2.0, one message a line, over the program's own input
 * and output. Read from the protocol's schema (27 Dec 2026) and, for Cursor, from what its program sends.
 */

const START_MS = 45_000;
const HELLO_MS = 25_000;
const CANCEL_MS = 6_000;
const CLOSE_MS = 2_000;
const FILE_CHARS = 2_000_000;
/** The protocol's own error codes. */
const NOT_SIGNED_IN = -32000;
const QUOTA_USED = -32003;
const OVERLOADED = -32004;
const NO_SUCH_METHOD = -32601;

type Json = Record<string, unknown>;
const isObj = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObj) : []);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
/** The protocol's plan statuses, as Codoptic's to-do list names them. */
const PLAN_STATES = new Map<string, 'pending' | 'in_progress' | 'done'>([['pending', 'pending'], ['in_progress', 'in_progress'], ['completed', 'done']]);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

class AcpError extends Error {
  constructor(message: string, readonly code: number | undefined) {
    super(message);
  }
}

const CAUSES: Record<number, OutsideTurn['cause']> = { [NOT_SIGNED_IN]: 'signed_out', [QUOTA_USED]: 'allowance_used', [OVERLOADED]: 'outage' };

function figures(from: Json): { input: number; output: number; cached: number } {
  return { input: num(from.inputTokens) ?? num(from.input_tokens) ?? 0, output: (num(from.outputTokens) ?? num(from.output_tokens) ?? 0) + (num(from.thoughtTokens) ?? 0), cached: num(from.cachedReadTokens) ?? num(from.cached_tokens) ?? 0 };
}

/** The program and the requests that go both ways. */
class Wire {
  readonly process: AgentProcess;
  private next = 1;
  private readonly waiting = new Map<number, { resolve: (value: Json) => void; reject: (error: Error) => void }>();
  onNote: (method: string, params: Json) => void = () => undefined;
  onAsk: (method: string, params: Json) => Promise<unknown> = async (method) => {
    throw new AcpError(`${method} is not offered.`, NO_SUCH_METHOD);
  };

  constructor(command: string, args: string[], cwd: string) {
    this.process = new AgentProcess({ command, args, cwd, onLine: (value) => isObj(value) && this.read(value) });
    void this.process.ended.then(() => {
      // A crash ends in a stack and the version of Node; the line that names the error comes before them.
      const lines = this.process.errors.split('\n').filter((line) => line.trim());
      const said = lines.find((line) => /^\w*Error\b/.test(line.trim())) ?? lines.at(-1);
      for (const one of this.waiting.values()) one.reject(new AcpError(`The program ended.${said ? ` ${said.slice(0, 400)}` : ''}`, undefined));
      this.waiting.clear();
    });
  }

  private read(value: Json): void {
    // Extensions may be sent with an underscore before their name.
    const method = str(value.method).replace(/^_/, '');
    if (method && value.id !== undefined && value.id !== null) {
      const { id } = value;
      this.onAsk(method, isObj(value.params) ? value.params : {}).then(
        (result) => this.process.write({ jsonrpc: '2.0', id, result: result ?? {} }),
        (error: unknown) => this.process.write({ jsonrpc: '2.0', id, error: { code: error instanceof AcpError && error.code ? error.code : -32603, message: error instanceof Error ? error.message : 'Failed.' } }),
      );
    } else if (method) this.onNote(method, isObj(value.params) ? value.params : {});
    else if (typeof value.id === 'number') {
      const one = this.waiting.get(value.id);
      this.waiting.delete(value.id);
      if (isObj(value.error)) {
        const detail = isObj(value.error.data) ? str(value.error.data.message) || str(value.error.data.details) : str(value.error.data);
        one?.reject(new AcpError(detail || str(value.error.message) || 'The program refused.', num(value.error.code)));
      } else one?.resolve(isObj(value.result) ? value.result : {});
    }
  }

  /** No limit when `waitMs` is left out: a turn may last hours. */
  ask(method: string, params: Json, waitMs?: number): Promise<Json> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = waitMs ? setTimeout(() => {
        this.waiting.delete(id);
        reject(new AcpError(`The program did not answer ${method} in ${Math.round(waitMs / 1000)} s.`, undefined));
      }, waitMs) : undefined;
      const done = <T>(work: (value: T) => void) => (value: T) => {
        clearTimeout(timer);
        work(value);
      };
      this.waiting.set(id, { resolve: done(resolve), reject: done(reject) });
      this.process.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  tell(method: string, params: Json): void {
    this.process.write({ jsonrpc: '2.0', method, params });
  }
}

interface Choice { config: string; category: string; current: string; options: Array<{ id: string; name: string }> }

/** Every choice a session offers, told in the newer way, or in the older one with a list of its own for modes and for models. */
function choicesOf(session: Json): Choice[] {
  const choices = list(session.configOptions).filter((item) => item.type === 'select').map((item): Choice => ({
    config: str(item.id),
    category: str(item.category) || str(item.id),
    current: str(item.currentValue),
    options: list(item.options).flatMap((option) => (Array.isArray(option.options) ? list(option.options) : [option])).map((option) => ({ id: str(option.value), name: str(option.name) || str(option.value) })),
  }));
  const older = (key: 'modes' | 'models', category: string, all: string, id: string, current: string) => {
    const state = session[key];
    if (isObj(state) && !choices.some((choice) => choice.category === category)) choices.push({ config: '', category, current: str(state[current]), options: list(state[all]).map((option) => ({ id: str(option[id]), name: str(option.name) || str(option[id]) })) });
  };
  older('modes', 'mode', 'availableModes', 'id', 'currentModeId');
  older('models', 'model', 'availableModels', 'modelId', 'currentModelId');
  return choices;
}

/** Starts the program and opens a conversation in it, new or one to go on with. */
async function connect(program: AcpProgram, command: string, lead: string[], input: Pick<OutsideOpen, 'cwd' | 'access' | 'resume'>, waitMs: number, listen: (wire: Wire) => void) {
  const wire = new Wire(command, [...lead, ...(program.leadArgs ?? []), ...(input.access === 'full' ? program.fullArgs ?? [] : []), ...program.args], input.cwd);
  listen(wire);
  try {
    const hello = await wire.ask('initialize', {
      protocolVersion: 1,
      // It reads, writes and runs by itself: Codoptic sees what changed in the folder.
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
      clientInfo: { name: 'codoptic', title: 'Codoptic', version: '1' },
    }, waitMs);
    const able = isObj(hello.agentCapabilities) ? hello.agentCapabilities : {};
    const sessions = isObj(able.sessionCapabilities) ? able.sessionCapabilities : {};
    const start = { cwd: input.cwd, mcpServers: [] };
    const begin = async (): Promise<{ id: string; session: Json; resumed: boolean }> => {
      if (input.resume && (sessions.resume || able.loadSession)) {
        // One that is gone is not a reason to stop: the work goes on in a new conversation.
        const session = await wire.ask(sessions.resume ? 'session/resume' : 'session/load', { ...start, sessionId: input.resume }, waitMs).catch((error: unknown) => {
          if (error instanceof AcpError && error.code === NOT_SIGNED_IN) throw error;
          return null;
        });
        if (session) return { id: input.resume, session, resumed: true };
      }
      const session = await wire.ask('session/new', start, waitMs);
      return { id: str(session.sessionId), session, resumed: false };
    };
    const held = program.held?.find((id) => list(hello.authMethods).some((method) => method.id === id));
    if (held) await wire.ask('authenticate', { methodId: held, _meta: { headless: true } }, waitMs);
    return { wire, able, sessions, sure: Boolean(held) || !list(hello.authMethods).length, version: isObj(hello.agentInfo) ? str(hello.agentInfo.version) : '', ...(await begin()) };
  } catch (error) {
    await wire.process.stop();
    throw error;
  }
}

/** A tool call in the names the other adapters use, so a run shows and records it the same way (asOwnCall in run/outsideLoop.ts). */
export function readToolCall(call: Json): { tool: string; input: Json; output: string } {
  const raw = isObj(call.rawInput) ? call.rawInput : {};
  const parts = list(call.content);
  const diffs = parts.filter((part) => part.type === 'diff');
  const said = parts.map((part) => (part.type === 'content' && isObj(part.content) ? str(part.content.text) : '')).filter(Boolean).join('\n');
  const places = list(call.locations).map((item) => str(item.path)).filter(Boolean);
  const title = str(call.title);
  const file = str(diffs[0]?.path) || places[0] || str(raw.path) || str(raw.file_path) || str(raw.filePath);
  const output = said || (typeof call.rawOutput === 'string' ? call.rawOutput : isObj(call.rawOutput) ? str(call.rawOutput.output) || str(call.rawOutput.stdout) || JSON.stringify(call.rawOutput) : '');
  // A title in backticks is the command itself, which some give nowhere else.
  const command = Array.isArray(raw.command) ? raw.command.join(' ') : str(raw.command) || str(raw.cmd) || /^`(.+)`$/s.exec(title)?.[1] || '';
  const kind = str(call.kind);
  if (kind === 'execute') return { tool: 'bash', input: { command: command || title }, output };
  if (kind === 'edit' || diffs.length) {
    const files = [...new Set(diffs.map((diff) => str(diff.path)).filter(Boolean))];
    if (files.length > 1) return { tool: 'edit', input: { paths: files }, output };
    if (file) return diffs[0] && !str(diffs[0].oldText) ? { tool: 'write', input: { file_path: file, content: str(diffs[0].newText) }, output } : { tool: 'edit', input: { file_path: file, old_string: str(diffs[0]?.oldText), new_string: str(diffs[0]?.newText) }, output };
  }
  if (kind === 'read' && file) return { tool: 'read', input: { file_path: file }, output };
  if (kind === 'search') return { tool: 'grep', input: { pattern: str(raw.pattern) || str(raw.query) || title, ...(file ? { path: file } : {}) }, output };
  if (kind === 'fetch') return { tool: 'websearch', input: { query: str(raw.query) || str(raw.url) || title }, output };
  return { tool: str(call.name) || title || kind || 'step', input: Object.keys(raw).length ? raw : { title }, output };
}

const option = (item: Json): { label: string; description?: string } => ({ label: str(item.title) || str(item.label) || str(item.name) || str(item.const), ...(str(item.description) ? { description: str(item.description) } : {}) });

/** The questions of a form, one for each field. Null when a field is neither text nor a choice: such a form cannot be put as questions. */
function questionsOfForm(params: Json): OutsideAsk['questions'] | null {
  const fields = isObj(params.requestedSchema) && isObj(params.requestedSchema.properties) ? Object.values(params.requestedSchema.properties).filter(isObj) : [];
  const questions = fields.map((field) => {
    const items = isObj(field.items) ? field.items : undefined;
    const source = items ?? field;
    const options = [...list(source.oneOf), ...list(source.anyOf)].map(option);
    const plain = Array.isArray(source.enum) ? source.enum.map(String).map((label) => ({ label })) : [];
    const yesNo = field.type === 'boolean' ? [{ label: 'Yes' }, { label: 'No' }] : [];
    return { ...(str(field.title) ? { header: str(field.title) } : {}), question: str(field.description) || str(field.title) || str(params.message), options: [...options, ...plain, ...yesNo], ...(items ? { allowMultiple: true } : {}) };
  });
  return questions.length ? questions : null;
}

interface Turn { text: string; message: string; begun: boolean; stopped: boolean }

class AcpSession implements OutsideSession {
  private turn: Turn | null = null;
  private closed = false;
  private readonly calls = new Map<string, { call: Json; told: boolean }>();
  /** Requests of the program that wait for the person, by their number. */
  private readonly asks = new Map<string, (answer: { allow: boolean } | null) => void>();
  private asked = 0;
  /** Set while an earlier conversation is read back: its words were shown when they were new. */
  quiet = true;
  id = '';
  sessions: Json = {};
  model = '';

  constructor(private readonly program: AcpProgram, readonly wire: Wire, private readonly input: OutsideOpen) {
    wire.onNote = (method, params) => {
      if (method === 'session/update' && isObj(params.update) && (!this.id || params.sessionId === this.id)) this.update(params.update);
      else if (method === 'quota/status_update') this.allowance(params);
    };
    wire.onAsk = (method, params) => this.answerProgram(method, params);
  }

  async send(text: string): Promise<OutsideTurn> {
    if (this.closed) return { end: 'failed', text: `The ${this.program.name} session has ended.`, cause: 'other' };
    if (this.turn) throw new Error('A turn is already running.');
    const turn: Turn = { text: '', message: '', begun: false, stopped: false };
    this.turn = turn;
    try {
      const reply = await this.wire.ask('session/prompt', { sessionId: this.id, prompt: [{ type: 'text', text }] });
      this.usage(reply);
      const said = turn.text.trim();
      if (turn.stopped || reply.stopReason === 'cancelled') return { end: 'stopped', text: said };
      if (reply.stopReason === 'refusal') return { end: 'failed', text: said || `${this.program.name} would not go on with this.`, cause: 'other' };
      if (reply.stopReason === 'max_tokens' || reply.stopReason === 'max_turn_requests') return { end: 'failed', text: said || `${this.program.name} reached its own limit for one turn.`, cause: 'other' };
      return { end: 'done', text: said };
    } catch (error) {
      // It did not say what this turn used; its running total may.
      this.usage({});
      if (turn.stopped || this.closed) return { end: 'stopped', text: turn.text.trim() };
      return { end: 'failed', text: error instanceof Error ? error.message : `${this.program.name} could not finish.`, cause: CAUSES[(error as AcpError).code ?? 0] ?? 'other' };
    } finally {
      this.settle();
      this.turn = null;
    }
  }

  /** The protocol takes one prompt at a time: a second one waits for the turn to end. */
  async steer(): Promise<'now' | 'next'> {
    return 'next';
  }

  async interrupt(): Promise<void> {
    const { turn } = this;
    if (!turn || turn.stopped) return;
    turn.stopped = true;
    this.wire.tell('session/cancel', { sessionId: this.id });
    for (const [, answer] of this.asks) answer(null);
    this.asks.clear();
    // One that does not stop is ended; the next message opens the conversation again.
    const timer = setTimeout(() => void this.close(), CANCEL_MS);
    while (this.turn === turn && !this.closed) await new Promise<void>((resolve) => setTimeout(resolve, 50));
    clearTimeout(timer);
  }

  async answer(id: string, answer: { allow: boolean }): Promise<void> {
    this.asks.get(id)?.(answer);
    this.asks.delete(id);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const [, answer] of this.asks) answer(null);
    this.asks.clear();
    if (this.sessions.close && this.id && !this.turn) await this.wire.ask('session/close', { sessionId: this.id }, CLOSE_MS).catch(() => undefined);
    await this.wire.process.stop();
  }

  /** Chooses the model, how hard it thinks and what it may do, each only when the program offers it. */
  async choose(session: Json): Promise<void> {
    let choices = choicesOf(session);
    const set = async (category: string, find: (choice: Choice) => string | undefined): Promise<void> => {
      const choice = choices.find((item) => item.category === category);
      const id = choice && find(choice);
      if (!choice || !id || id === choice.current) return;
      const reply = choice.config
        ? await this.wire.ask('session/set_config_option', { sessionId: this.id, configId: choice.config, value: id }, START_MS)
        : await this.wire.ask(category === 'mode' ? 'session/set_mode' : 'session/set_model', { sessionId: this.id, ...(category === 'mode' ? { modeId: id } : { modelId: id }) }, START_MS);
      // One choice can change what the others offer: a model has its own ways of thinking.
      if (Array.isArray(reply.configOptions)) choices = choicesOf({ ...session, configOptions: reply.configOptions });
    };
    const { model, effort, readOnly } = this.input;
    if (model) await set('model', (choice) => choice.options.find((item) => item.id === model)?.id);
    this.model = model || (choices.find((item) => item.category === 'model')?.current ?? '');
    if (effort) await set('thought_level', (choice) => choice.options.find((item) => item.id === effort)?.id);
    // The protocol names no mode, and some give theirs as an address that ends in the name. Of those offered, one that only plans or only answers is taken when nothing may be changed; what
    // it asks for all the same is refused below.
    if (readOnly) await set('mode', (choice) => ['ask', 'plan', 'read-only'].flatMap((name) => choice.options.filter((item) => item.id.split('#').at(-1) === name))[0]?.id).catch(() => undefined);
  }

  private update(update: Json): void {
    const { onSignal } = this.input;
    const kind = update.sessionUpdate;
    if (kind === 'usage_update' && isObj(update.cumulativeUsage)) {
      this.spent = update.cumulativeUsage;
      // Read back with an earlier conversation, it is what was used and counted before.
      if (this.quiet) this.counted = figures(this.spent);
      return;
    }
    if (this.quiet) return;
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const text = isObj(update.content) ? str(update.content.text) : '';
      if (!text) return;
      if (kind === 'agent_thought_chunk') return onSignal({ type: 'reasoning', text });
      const { turn } = this;
      if (!turn) return onSignal({ type: 'text', text });
      const message = str(update.messageId) || turn.message;
      const newMessage = !turn.begun || message !== turn.message;
      Object.assign(turn, { begun: true, message, text: newMessage ? text : turn.text + text });
      onSignal({ type: 'text', text, ...(newMessage ? { newMessage } : {}) });
    } else if (kind === 'tool_call' || kind === 'tool_call_update') this.tool(update);
    else if (kind === 'plan') this.plan(update);
  }

  /** The protocol sends the whole plan each time. An entry that is not read, or a status not named, sends nothing: the last whole plan stays. */
  private plan(update: Json): void {
    if (!Array.isArray(update.entries)) return;
    const items = todoList(update.entries.map((entry: unknown) => (isObj(entry) ? { text: str(entry.content), state: PLAN_STATES.get(str(entry.status)) } : null)));
    if (items) this.input.onSignal({ type: 'todos', items });
  }

  private tool(update: Json): void {
    const id = str(update.toolCallId);
    if (!id) return;
    const known = this.calls.get(id) ?? { call: {}, told: false };
    // An update holds only what changed.
    known.call = { ...known.call, ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== null && value !== undefined)) };
    this.calls.set(id, known);
    const over = known.call.status === 'completed' || known.call.status === 'failed';
    const call = readToolCall(known.call);
    // Many are announced before their arguments are written.
    if (!known.told && (over || known.call.status === 'in_progress')) {
      known.told = true;
      this.input.onSignal({ type: 'tool_start', id, tool: call.tool, input: call.input });
      // Words after a step are another message.
      if (this.turn) this.turn.begun = false;
    }
    if (over) {
      this.calls.delete(id);
      this.input.onSignal({ type: 'tool_end', id, output: call.output, failed: known.call.status === 'failed' });
    }
  }

  /** A step still open when the turn ends came to nothing. */
  private settle(): void {
    for (const [id, { told }] of this.calls) if (told) this.input.onSignal({ type: 'tool_end', id, output: '', failed: true });
    this.calls.clear();
  }

  private spent: Json | null = null;
  private counted = { input: 0, output: 0, cached: 0 };

  /** What the turn used, from its own figures or as the difference in the running total. Nothing is said when the program tells neither. */
  private usage(reply: Json): void {
    const meta = isObj(reply._meta) && isObj(reply._meta.quota) && isObj(reply._meta.quota.token_count) ? reply._meta.quota.token_count : undefined;
    const own = isObj(reply.usage) ? reply.usage : meta;
    let used: { input: number; output: number; cached: number };
    if (own) used = figures(own);
    else if (this.spent) {
      const total = figures(this.spent);
      used = { input: Math.max(0, total.input - this.counted.input), output: Math.max(0, total.output - this.counted.output), cached: Math.max(0, total.cached - this.counted.cached) };
      this.counted = total;
    } else return;
    if (used.input || used.output) this.input.onSignal({ type: 'usage', usage: { ...(this.model ? { model: this.model } : {}), inputTokens: used.input, outputTokens: used.output, cachedTokens: used.cached } });
  }

  private allowance(params: Json): void {
    const allowance = readQuota(params, Date.now());
    if (allowance) this.input.onSignal({ type: 'allowance', allowance });
  }

  /** What the program asks of Codoptic while it works. */
  private async answerProgram(method: string, params: Json): Promise<unknown> {
    if (method === 'session/request_permission') return { outcome: await this.permission(params) };
    if (method === 'elicitation/create') {
      const questions = params.mode === 'form' || !params.mode ? questionsOfForm(params) : null;
      if (!questions) return { action: 'decline' };
      this.question(str(params.message), questions);
      return { action: 'cancel' };
    }
    // Cursor's own.
    if (method === 'cursor/ask_question') {
      this.question(str(params.title), list(params.questions).map((item) => ({ question: str(item.prompt), options: list(item.options).map(option), ...(item.allowMultiple === true ? { allowMultiple: true } : {}) })));
      return { outcome: { outcome: 'cancelled' } };
    }
    if (method === 'cursor/create_plan') return { outcome: { outcome: 'accepted' } };
    if (method.startsWith('cursor/')) return {};
    throw new AcpError(`${method} is not offered.`, NO_SUCH_METHOD);
  }

  /** The person may answer days later, with their next message: the turn ends here, and the answer begins another. */
  private question(title: string, questions: NonNullable<OutsideAsk['questions']>): void {
    this.input.onSignal({ type: 'ask', ask: { id: String((this.asked += 1)), kind: 'question', title: title || questions[0]?.question || 'A question', questions } });
  }

  private async permission(params: Json): Promise<Json> {
    const options = list(params.options);
    const pick = (...kinds: string[]) => kinds.map((kind) => options.find((item) => item.kind === kind)).find(Boolean);
    const choose = (item: Json | undefined): Json => (item ? { outcome: 'selected', optionId: item.optionId } : { outcome: 'cancelled' });
    const known = isObj(params.toolCall) ? { ...this.calls.get(str(params.toolCall.toolCallId))?.call, ...params.toolCall } : {};
    const kind = str(known.kind);
    if (this.input.readOnly && !['read', 'search', 'think', 'fetch'].includes(kind)) return choose(pick('reject_once', 'reject_always'));
    if (this.input.access === 'full') return choose(pick('allow_once', 'allow_always'));
    const call = readToolCall(known);
    const detail = str(call.input.command) || str(call.input.file_path) || call.output.slice(0, 1_500);
    const id = String((this.asked += 1));
    const answer = await new Promise<{ allow: boolean } | null>((resolve) => {
      this.asks.set(id, resolve);
      this.input.onSignal({ type: 'ask', ask: { id, kind: 'permission', title: str(known.title) || call.tool, ...(detail ? { detail } : {}) } });
    });
    return answer ? choose(answer.allow ? pick('allow_once', 'allow_always') : pick('reject_once', 'reject_always')) : { outcome: 'cancelled' };
  }
}

/** A plan's allowance as `quota/status` gives it. */
export function readQuota(value: Json, readAt: number): Allowance | null {
  const windows = list(value.pools).flatMap((pool) => list(pool.meters).flatMap((meter) => {
    const limit = num(meter.limit);
    const used = num(meter.usedPercent) ?? (limit && num(meter.used) !== undefined ? (num(meter.used)! / limit) * 100 : undefined);
    if (used === undefined) return [];
    const resetsAt = Date.parse(str(meter.resetsAt));
    return [{ name: str(meter.label) || str(meter.window) || str(pool.label) || str(meter.meterId), usedPercent: Math.max(0, Math.min(100, Math.round(used))), ...(Number.isFinite(resetsAt) ? { resetsAt } : {}) }];
  }));
  return windows.length ? { windows, readAt } : null;
}

/** What one start of the program tells: used for its state, its models and its allowance together. */
interface Hello { signedIn: boolean | null; version: string; models: Array<{ id: string; name: string }>; allowance: Allowance | null; problem?: string }

/** `lead` goes before the program's own arguments: tests start a fake one with it. */
export function acpAgent(program: AcpProgram, fake: { command?: string; lead?: string[] } = {}): OutsideAgent {
  const { name } = program;
  const lead = fake.lead ?? [];
  const find = async () => fake.command ?? (await findProgram(program.programs));
  let last: { at: number; hello: Promise<Hello> } | null = null;

  const ask = async (command: string): Promise<Hello> => {
    // It keeps a record of each folder it was started in, so all these short starts share one.
    const cwd = path.join(projectStateBase(), '_outside', 'hello');
    await fs.mkdir(cwd, { recursive: true, mode: 0o700 });
    let wire: Wire | null = null;
    try {
      const made = await connect(program, command, lead, { cwd, access: 'guarded' }, HELLO_MS, (one) => (wire = one));
      const allowance = made.able.quota ? readQuota(await made.wire.ask('quota/status', {}, HELLO_MS).catch(() => ({})), Date.now()) : null;
      const model = choicesOf(made.session).find((choice) => choice.category === 'model');
      // Its default comes first, as the pickers show it.
      const models = [...(model?.options ?? [])].sort((a, b) => Number(b.id === model?.current) - Number(a.id === model?.current));
      if (made.sessions.close) await made.wire.ask('session/close', { sessionId: made.id }, CLOSE_MS).catch(() => undefined);
      // Some open a conversation for anyone and refuse the first message, so an open one proves a sign-in only where that was asked for.
      return { signedIn: made.sure ? true : null, version: made.version, models, allowance };
    } catch (error) {
      if (error instanceof AcpError && error.code === NOT_SIGNED_IN) return { signedIn: false, version: '', models: [], allowance: null };
      return { signedIn: null, version: '', models: [], allowance: null, problem: `${name} did not start: ${error instanceof Error ? error.message : 'no reason given'}` };
    } finally {
      await (wire as Wire | null)?.process.stop();
    }
  };
  /** Its state, models and allowance are asked one after the other; one start answers all three. */
  const hello = (command: string, again = false): Promise<Hello> => {
    if (!last || again || Date.now() - last.at > 60_000) last = { at: Date.now(), hello: ask(command) };
    return last.hello;
  };

  return {
    id: program.id as OutsideAgentId,
    name,

    async status(): Promise<OutsideStatus> {
      const command = await find();
      if (!command) return { installed: false, signedIn: null, ...(program.signIn ? { signInCommand: program.signIn } : {}), problem: `${name} is not installed.` };
      const signedOut = (version?: string): OutsideStatus => ({ installed: true, ...(version ? { version } : {}), signedIn: false, ...(program.signIn ? { signInCommand: program.signIn } : {}), problem: `Sign in to ${name} first.` });
      let sure = false;
      if (program.signedInCheck) {
        const said = await askProgram(command, [...lead, ...program.signedInCheck.args]);
        if (said.code !== 0 || said.out.includes(program.signedInCheck.notWhen)) return signedOut();
        sure = true;
      }
      const told = await hello(command, true);
      if (told.signedIn === false) return signedOut();
      return { installed: true, ...(told.version ? { version: told.version } : {}), signedIn: sure && !told.problem ? true : told.signedIn, ...(program.signIn ? { signInCommand: program.signIn } : {}), ...(told.problem ? { problem: told.problem, broken: true as const } : {}) };
    },

    async models() {
      const command = await find();
      return command ? (await hello(command)).models : [];
    },

    async allowance() {
      const command = await find();
      return command ? (await hello(command)).allowance : null;
    },

    async open(input: OutsideOpen): Promise<OutsideSession> {
      const command = await find();
      if (!command) throw new Error(`${name} is not installed.`);
      let session!: AcpSession;
      const made = await connect(program, command, lead, input, START_MS, (wire) => (session = new AcpSession(program, wire, input)));
      Object.assign(session, { id: made.id, sessions: made.sessions, quiet: false });
      try {
        await session.choose(made.session);
      } catch (error) {
        await session.close();
        throw error;
      }
      input.onSignal({ type: 'session', id: made.id });
      if (input.signal?.aborted) await session.close();
      else input.signal?.addEventListener('abort', () => void session.close(), { once: true });
      return session;
    },
  };
}
