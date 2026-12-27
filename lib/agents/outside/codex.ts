import { execFile } from 'node:child_process';
import { scrubbedChildEnv } from '@/lib/security/secrets';
import { AgentProcess, findProgram } from './process';
import { todoList } from './types';
import type {
  Allowance,
  AllowanceWindow,
  OutsideAgent,
  OutsideAccess,
  OutsideOpen,
  OutsideSession,
  OutsideSignal,
  OutsideStatus,
  OutsideTodo,
  OutsideTurn,
} from './types';

/**
 * Codex over `codex app-server` (JSON-RPC on stdio, one line of JSON per message, no `jsonrpc` field). The method names and
 * parameter shapes are from the schema of the installed version (0.166.0), generated with `codex app-server
 * generate-json-schema`, not from memory.
 */

const REQUEST_MS = 60_000;
const CLIENT = { name: 'codoptic', title: 'Codoptic', version: '1' };
const PLAN_STATES = new Map<unknown, OutsideTodo['state']>([['pending', 'pending'], ['inProgress', 'in_progress'], ['completed', 'done']]);
/** JSON-RPC "method not found": the reply to a server request Codoptic does not handle. */
const METHOD_NOT_FOUND = -32601;

export interface CodexOptions {
  /** The program to run; defaults to `codex` on the PATH. Tests point this at a fake program. */
  command?: string;
  /** Arguments placed before `app-server`, such as a fake program's script path. */
  prefix?: string[];
}

/** The thread settings for each access level. `full` never asks; `guarded` asks on request inside the workspace; `readOnly` is the read-only sandbox. */
export function codexAccess(access: OutsideAccess, readOnly?: boolean): { approvalPolicy: string; sandbox: string } {
  if (readOnly) return { approvalPolicy: 'on-request', sandbox: 'read-only' };
  if (access === 'full') return { approvalPolicy: 'never', sandbox: 'danger-full-access' };
  return { approvalPolicy: 'on-request', sandbox: 'workspace-write' };
}

/** Maps a turn's structured error to a cause. Only `codexErrorInfo` is read, never the message text. */
export function codexCause(info: unknown): OutsideTurn['cause'] {
  switch (info) {
    case 'unauthorized':
      return 'signed_out';
    case 'usageLimitExceeded':
    case 'rateLimitExceeded':
    case 'sessionBudgetExceeded':
      return 'allowance_used';
    case 'serverOverloaded':
    case 'internalServerError':
      return 'outage';
    default:
      return 'other';
  }
}

const WINDOW_NAMES: Array<[number, string]> = [
  [300, '5 hours'],
  [10080, 'Week'],
];

function windowName(minutes: unknown): string {
  if (typeof minutes !== 'number') return 'Window';
  return WINDOW_NAMES.find(([value]) => value === minutes)?.[1] ?? `${minutes} min`;
}

/** The allowance from an `account/rateLimits/read` snapshot. Windows are as the program reports them, never estimated. */
export function codexAllowance(snapshot: unknown, readAt: number): Allowance | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const data = snapshot as Record<string, unknown>;
  const windows: AllowanceWindow[] = [];
  for (const key of ['primary', 'secondary'] as const) {
    const entry = data[key] as { usedPercent?: unknown; resetsAt?: unknown; windowDurationMins?: unknown } | null | undefined;
    if (!entry || typeof entry.usedPercent !== 'number') continue;
    windows.push({
      name: windowName(entry.windowDurationMins),
      usedPercent: Math.max(0, Math.min(100, entry.usedPercent)),
      ...(typeof entry.resetsAt === 'number' ? { resetsAt: entry.resetsAt * 1000 } : {}),
    });
  }
  if (windows.length === 0) return null;
  const credits = data.credits as { hasCredits?: unknown; unlimited?: unknown; balance?: unknown } | null | undefined;
  const credit = credits?.hasCredits === true && credits.unlimited !== true && typeof credits.balance === 'string' ? credits.balance : undefined;
  const plan = typeof data.planType === 'string' ? data.planType : undefined;
  return { ...(plan ? { plan } : {}), windows, ...(credit ? { credit } : {}), readAt };
}

/** Starts `codex app-server` with a clean environment in a group of its own, and sends and answers JSON-RPC over it. */
class AppServer {
  readonly process: AgentProcess;
  private next = 1;
  private waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  onRequest: (id: number | string, method: string, params: Record<string, unknown>) => void = () => undefined;
  onNotification: (method: string, params: Record<string, unknown>) => void = () => undefined;

  constructor(command: string, args: string[], cwd: string) {
    this.process = new AgentProcess({
      command,
      args,
      cwd,
      onLine: (value) => this.route(value),
    });
    void this.process.ended.then(() => {
      for (const [, one] of this.waiting) one.reject(new Error(this.process.errors || 'Codex stopped.'));
      this.waiting.clear();
    });
  }

  private route(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const message = value as Record<string, unknown>;
    const hasId = typeof message.id === 'number' || typeof message.id === 'string';
    if (hasId && typeof message.method === 'string') {
      this.onRequest(message.id as number | string, message.method, (message.params as Record<string, unknown>) ?? {});
      return;
    }
    if (hasId && typeof message.id === 'number') {
      const one = this.waiting.get(message.id);
      if (!one) return;
      this.waiting.delete(message.id);
      const error = message.error as { message?: unknown; code?: unknown; data?: unknown } | undefined;
      if (error) one.reject(Object.assign(new Error(String(error.message ?? 'Codex refused the request.')), { data: error.data }));
      else one.resolve(message.result);
      return;
    }
    if (typeof message.method === 'string') this.onNotification(message.method, (message.params as Record<string, unknown>) ?? {});
  }

  // Each caller reads only the fields of the schema it asked for; the reply is not checked here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  request(method: string, params?: Record<string, unknown>, waitMs = REQUEST_MS): Promise<any> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`Codex did not answer ${method}.`));
      }, waitMs);
      this.waiting.set(id, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      this.process.write({ id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  reply(id: number | string, result: unknown): void {
    this.process.write({ id, result });
  }

  replyError(id: number | string, message: string): void {
    this.process.write({ id, error: { code: METHOD_NOT_FOUND, message } });
  }

  async initialize(): Promise<void> {
    await this.request('initialize', { clientInfo: CLIENT, capabilities: { experimentalApi: false } }, 20_000);
    this.process.write({ method: 'initialized' });
  }

  async stop(): Promise<void> {
    await this.process.stop();
  }
}

/** Runs one short request against a fresh server (status, limits, models) and stops it again. */
async function withServer<T>(command: string, prefix: string[], run: (server: AppServer) => Promise<T>): Promise<T | null> {
  const server = new AppServer(command, [...prefix, 'app-server'], process.cwd());
  try {
    await server.initialize();
    return await run(server);
  } catch {
    return null;
  } finally {
    await server.stop();
  }
}

function runCodex(command: string, args: string[], waitMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(command, args, { env: scrubbedChildEnv(process.env) as NodeJS.ProcessEnv, timeout: waitMs, maxBuffer: 1_000_000 }, (error, stdout) =>
      resolve(error && !stdout ? null : String(stdout)),
    );
  });
}

type Pending = {
  resolve: (turn: OutsideTurn) => void;
  turnId?: string;
  interrupted: boolean;
  lastText: string;
  streamedItems: Set<string>;
};

export function createCodexAgent(options: CodexOptions = {}): OutsideAgent {
  const prefix = options.prefix ?? [];
  const resolveCommand = async (): Promise<string | null> => options.command ?? (await findProgram(['codex']));

  return {
    id: 'codex',
    name: 'Codex',

    async status(): Promise<OutsideStatus> {
      const command = await resolveCommand();
      if (!command) return { installed: false, signedIn: null, signInCommand: 'codex login', problem: 'Codex is not installed.' };
      const version = await runCodex(command, [...prefix, '--version'], 15_000);
      // Only whether an account is there; its email and plan are not kept.
      const signedIn = await withServer(command, prefix, async (server) => {
        const reply = await server.request('account/read', { refreshToken: false });
        return reply?.account !== null && reply?.account !== undefined;
      });
      return {
        installed: true,
        version: version?.trim().split(/\s+/).pop(),
        signedIn: typeof signedIn === 'boolean' ? signedIn : null,
        signInCommand: 'codex login',
        ...(signedIn === false ? { problem: 'Sign in to Codex first.' } : {}),
      };
    },

    async models(): Promise<Array<{ id: string; name: string }>> {
      const command = await resolveCommand();
      if (!command) return [];
      const models = await withServer(command, prefix, async (server) => {
        const found: Array<{ id: string; name: string }> = [];
        let cursor: string | null | undefined;
        for (let page = 0; page < 10; page++) {
          const reply = await server.request('model/list', { includeHidden: false, ...(cursor ? { cursor } : {}) });
          for (const model of (reply?.data ?? []) as Array<{ id?: unknown; displayName?: unknown }>) {
            if (typeof model.id === 'string') found.push({ id: model.id, name: typeof model.displayName === 'string' ? model.displayName : model.id });
          }
          cursor = typeof reply?.nextCursor === 'string' ? reply.nextCursor : null;
          if (!cursor) break;
        }
        return found;
      });
      return models ?? [];
    },

    // Reads the limits from a server of its own: no thread is started.
    async allowance(): Promise<Allowance | null> {
      const command = await resolveCommand();
      if (!command) return null;
      const result = await withServer(command, prefix, async (server) => {
        const reply = await server.request('account/rateLimits/read');
        return codexAllowance(reply?.rateLimits, Date.now());
      });
      return result ?? null;
    },

    async open(input: OutsideOpen): Promise<OutsideSession> {
      const command = await resolveCommand();
      if (!command) throw new Error('Codex is not installed.');
      const server = new AppServer(command, [...prefix, 'app-server'], input.cwd);
      const session = new CodexSession(server, input);
      try {
        await server.initialize();
        const settings = codexAccess(input.access, input.readOnly);
        const common = {
          cwd: input.cwd,
          approvalPolicy: settings.approvalPolicy,
          sandbox: settings.sandbox,
          ...(input.model ? { model: input.model } : {}),
        };
        const thread = input.resume
          ? await server.request('thread/resume', { threadId: input.resume, ...common, excludeTurns: true })
          : await server.request('thread/start', common);
        session.attach(thread);
      } catch (error) {
        await server.stop();
        throw new Error(server.process.errors || (error instanceof Error ? error.message : 'Codex did not start.'));
      }
      if (input.signal?.aborted) await session.close();
      else input.signal?.addEventListener('abort', () => void session.close(), { once: true });
      return session;
    },
  };
}

class CodexSession implements OutsideSession {
  private threadId = '';
  private model: string | undefined;
  private effort: string | undefined;
  private pending: Pending | null = null;
  /** Server requests waiting for an answer: the id shown to the person maps back to the JSON-RPC id. */
  private asks = new Map<string, number | string>();
  /** The last usage reported, by its total. A repeated update for the same reply carries the same total and is not counted again. */
  private lastTotal = -1;
  private closed = false;

  constructor(
    private readonly server: AppServer,
    private readonly input: OutsideOpen,
  ) {
    server.onRequest = (id, method, params) => this.onServerRequest(id, method, params);
    server.onNotification = (method, params) => this.onNotification(method, params);
    void server.process.ended.then(() => this.exited());
  }

  attach(reply: { thread?: { id?: unknown }; model?: unknown; reasoningEffort?: unknown }): void {
    const id = reply.thread?.id;
    if (typeof id !== 'string') throw new Error('Codex did not return a conversation.');
    this.threadId = id;
    this.model = typeof reply.model === 'string' ? reply.model : undefined;
    this.effort = typeof reply.reasoningEffort === 'string' ? reply.reasoningEffort : this.input.effort;
    this.input.onSignal({ type: 'session', id });
  }

  send(text: string): Promise<OutsideTurn> {
    if (this.closed) return Promise.resolve({ end: 'failed', text: 'The Codex session has ended.', cause: 'other' });
    if (this.pending) return Promise.reject(new Error('A message is already being answered.'));
    return this.startTurn(text);
  }

  private startTurn(text: string): Promise<OutsideTurn> {
    return new Promise((resolve) => {
      const pending: Pending = { resolve, interrupted: false, lastText: '', streamedItems: new Set() };
      this.pending = pending;
      this.server
        .request('turn/start', {
          threadId: this.threadId,
          input: [{ type: 'text', text, text_elements: [] }],
          ...(this.model ? { model: this.model } : {}),
          ...(this.effort ? { effort: this.effort } : {}),
        })
        .then((reply) => {
          const turnId = reply?.turn?.id;
          if (typeof turnId !== 'string') return;
          pending.turnId = turnId;
          if (pending.interrupted) void this.interrupt();
        })
        .catch((error: Error & { data?: { codexErrorInfo?: unknown } }) => {
          this.finish(pending, { end: 'failed', text: error.message, cause: codexCause(error.data?.codexErrorInfo) });
        });
    });
  }

  async steer(text: string): Promise<'now' | 'next'> {
    const turnId = this.pending?.turnId;
    if (this.closed || !turnId) return 'next';
    return this.server.request('turn/steer', { threadId: this.threadId, expectedTurnId: turnId, input: [{ type: 'text', text, text_elements: [] }] }).then(() => 'now' as const, () => 'next' as const);
  }

  async interrupt(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    pending.interrupted = true;
    if (!pending.turnId) return; // Sent once the turn id is known.
    const turnId = pending.turnId;
    try {
      await this.server.request('turn/interrupt', { threadId: this.threadId, turnId }, 15_000);
    } catch {
      // The turn is ended below either way.
    }
    this.finish(pending, { end: 'stopped', text: pending.lastText });
  }

  async answer(id: string, answer: { allow: boolean; text?: string }): Promise<void> {
    const rpcId = this.asks.get(id);
    if (rpcId === undefined) return;
    this.asks.delete(id);
    // A refusal declines and lets the turn go on; `cancel` would stop the turn itself.
    this.server.reply(rpcId, { decision: answer.allow ? 'accept' : 'decline' });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const pending = this.pending;
    if (pending) this.finish(pending, { end: 'stopped', text: pending.lastText });
    await this.server.stop();
  }

  private exited(): void {
    this.closed = true;
    const pending = this.pending;
    if (pending) this.finish(pending, { end: 'failed', text: this.server.process.errors || 'Codex stopped in the middle of a turn.', cause: 'other' });
  }

  private finish(pending: Pending, turn: OutsideTurn): void {
    if (this.pending !== pending) return;
    this.pending = null;
    pending.resolve(turn);
  }

  private emit(signal: OutsideSignal): void {
    this.input.onSignal(signal);
  }

  /** Notifications for another turn, or another thread, are ignored. */
  private forThisTurn(params: Record<string, unknown>): Pending | null {
    const pending = this.pending;
    if (!pending || params.threadId !== this.threadId) return null;
    if (pending.turnId !== undefined && params.turnId !== pending.turnId) return null;
    return pending;
  }

  private onNotification(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'turn/started': {
        const turn = params.turn as { id?: unknown } | undefined;
        if (this.pending && params.threadId === this.threadId && typeof turn?.id === 'string' && !this.pending.turnId) this.pending.turnId = turn.id;
        return;
      }
      case 'turn/completed':
        this.onTurnCompleted(params);
        return;
      case 'item/agentMessage/delta': {
        const pending = this.forThisTurn(params);
        if (!pending || typeof params.delta !== 'string') return;
        const itemId = String(params.itemId);
        const newMessage = !pending.streamedItems.has(itemId);
        pending.streamedItems.add(itemId);
        // The turn's words are its last message, not all of them in a row.
        pending.lastText = newMessage ? params.delta : pending.lastText + params.delta;
        this.emit({ type: 'text', text: params.delta, newMessage });
        return;
      }
      case 'item/reasoning/textDelta':
      case 'item/reasoning/summaryTextDelta': {
        if (!this.forThisTurn(params) || typeof params.delta !== 'string') return;
        this.emit({ type: 'reasoning', text: params.delta });
        return;
      }
      case 'turn/plan/updated': {
        // The whole plan each time.
        if (!this.forThisTurn(params) || !Array.isArray(params.plan)) return;
        const items = todoList(params.plan.map((step: { step?: unknown; status?: unknown } | null) => ({ text: step?.step, state: PLAN_STATES.get(step?.status) })));
        if (items) this.emit({ type: 'todos', items });
        return;
      }
      case 'item/started':
      case 'item/completed': {
        const pending = this.forThisTurn(params);
        if (!pending) return;
        this.onItem(pending, method === 'item/started', params.item as Record<string, unknown> | undefined);
        return;
      }
      case 'thread/tokenUsage/updated':
        this.onTokenUsage(params);
        return;
      case 'account/rateLimits/updated': {
        const allowance = codexAllowance(params.rateLimits, Date.now());
        if (allowance) this.emit({ type: 'allowance', allowance });
        return;
      }
      case 'serverRequest/resolved': {
        const requestId = params.requestId;
        for (const [id, rpcId] of this.asks) if (rpcId === requestId) this.asks.delete(id);
        return;
      }
      default:
        return; // Unknown notifications are ignored.
    }
  }

  private onItem(pending: Pending, started: boolean, item: Record<string, unknown> | undefined): void {
    if (!item || typeof item.id !== 'string') return;
    const id = item.id;
    switch (item.type) {
      case 'agentMessage':
        if (!started && typeof item.text === 'string' && !pending.streamedItems.has(id)) {
          pending.streamedItems.add(id);
          pending.lastText = item.text;
          this.emit({ type: 'text', text: item.text, newMessage: true });
        }
        return;
      case 'commandExecution':
        if (started) this.emit({ type: 'tool_start', id, tool: 'run_command', input: { command: item.command ?? '', cwd: item.cwd ?? '' } });
        else {
          const exitCode = typeof item.exitCode === 'number' ? item.exitCode : null;
          const output = `${String(item.aggregatedOutput ?? '').replace(/\n$/, '')}${exitCode === null ? '' : `\nExit code ${exitCode}`}`;
          this.emit({ type: 'tool_end', id, output, failed: item.status === 'failed' || (exitCode !== null && exitCode !== 0) });
        }
        return;
      case 'fileChange': {
        const changes = Array.isArray(item.changes) ? (item.changes as Array<{ path?: unknown }>) : [];
        if (started) this.emit({ type: 'tool_start', id, tool: 'edit_file', input: { paths: changes.map((change) => String(change.path ?? '')) } });
        else this.emit({ type: 'tool_end', id, output: String(item.status ?? 'done'), failed: item.status === 'failed' });
        return;
      }
      case 'mcpToolCall':
      case 'dynamicToolCall': {
        const tool = item.type === 'mcpToolCall' ? `${String(item.server ?? '')}.${String(item.tool ?? '')}` : String(item.tool ?? '');
        if (started) this.emit({ type: 'tool_start', id, tool, input: (item.arguments as Record<string, unknown>) ?? {} });
        else this.emit({ type: 'tool_end', id, output: JSON.stringify(item.result ?? item.contentItems ?? item.error ?? null).slice(0, 4000), failed: item.status === 'failed' });
        return;
      }
      default:
        return; // Other item kinds are not shown yet.
    }
  }

  private onTurnCompleted(params: Record<string, unknown>): void {
    const turn = params.turn as { id?: unknown; status?: unknown; error?: { message?: unknown; codexErrorInfo?: unknown } | null } | undefined;
    if (params.threadId !== this.threadId || typeof turn?.id !== 'string') return;
    const pending = this.pending;
    if (!pending || (pending.turnId !== undefined && pending.turnId !== turn.id)) return;
    if (turn.status === 'completed') this.finish(pending, { end: 'done', text: pending.lastText });
    else if (turn.status === 'interrupted') this.finish(pending, { end: 'stopped', text: pending.lastText });
    else if (turn.status === 'failed') {
      this.finish(pending, {
        end: 'failed',
        text: typeof turn.error?.message === 'string' ? turn.error.message : pending.lastText || 'Codex could not finish.',
        cause: codexCause(turn.error?.codexErrorInfo),
      });
    }
  }

  private onTokenUsage(params: Record<string, unknown>): void {
    if (params.threadId !== this.threadId) return;
    // Gone on with, a conversation first repeats the figures of its last reply, before the turn has begun anything.
    const repeated = this.input.resume !== undefined && this.lastTotal === -1;
    const usage = params.tokenUsage as { total?: { totalTokens?: unknown }; last?: Record<string, unknown> } | undefined;
    const total = usage?.total?.totalTokens;
    const last = usage?.last;
    if (typeof total !== 'number' || !last) return;
    // The update names both the running total and the reply just finished. Only the reply is sent, once.
    if (total === this.lastTotal) return;
    this.lastTotal = total;
    if (repeated && (!this.pending?.turnId || params.turnId !== this.pending.turnId)) return;
    const num = (value: unknown) => (typeof value === 'number' ? value : undefined);
    this.emit({
      type: 'usage',
      usage: {
        ...(this.model ? { model: this.model } : {}),
        ...(num(last.inputTokens) !== undefined ? { inputTokens: num(last.inputTokens) } : {}),
        ...(num(last.outputTokens) !== undefined ? { outputTokens: num(last.outputTokens) } : {}),
        ...(num(last.cachedInputTokens) !== undefined ? { cachedTokens: num(last.cachedInputTokens) } : {}),
      },
    });
  }

  private onServerRequest(id: number | string, method: string, params: Record<string, unknown>): void {
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      const askId = String(id);
      this.asks.set(askId, id);
      const isCommand = method === 'item/commandExecution/requestApproval';
      this.emit({
        type: 'ask',
        ask: {
          id: askId,
          kind: 'permission',
          title: isCommand ? 'Run a command?' : 'Change files?',
          detail: isCommand
            ? String(params.command ?? params.reason ?? '')
            : String(params.reason ?? params.grantRoot ?? 'Changes to files in the project'),
        },
      });
      return;
    }
    this.server.replyError(id, 'Not supported by Codoptic.');
  }
}

export const codex: OutsideAgent = createCodexAgent();
