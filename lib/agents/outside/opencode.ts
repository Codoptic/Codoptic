import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { AgentProcess, askProgram, findProgram } from './process';
import type {
  Allowance,
  AllowanceWindow,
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
 * OpenCode through its own local server (`serve`, v2 API) on 127.0.0.1, one server per session. The installed build (2.5.1)
 * publishes its OpenAPI document at /openapi.json; the shapes below were read from that document and from live responses of
 * an isolated copy. The version in the source tree (2.6.7) differs; the notes in the report list what could differ.
 */

/** How the program is started. Tests point this at a fake program; the installed app's CLI is the default. */
export interface OpenCodeProgram {
  command: string;
  /** Arguments that go before OpenCode's own, such as a script path for a fake server. */
  lead: string[];
}

const APP_CLI = '/Applications/OpenCode.app/Contents/Resources/opencode-cli';
const USER = 'opencode';
const READY_MS = 20_000;
const SSE_RETRIES = 5;

type Json = Record<string, unknown>;
const isObj = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const firstStr = (...values: unknown[]) => values.map(str).find((value) => value !== undefined);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Resolves when the promise does, or after `ms`, whichever comes first; the timer never outlives the wait. */
function within(ms: number, promise: Promise<unknown>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void promise.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Access rules for one session. They go in the session's own settings at start; OpenCode's own config is never written. */
export interface PermissionRule {
  action: string;
  resource: string;
  effect: 'allow' | 'deny' | 'ask';
}

/** Last matching rule wins in OpenCode, so the general rules come first and the folder rules after them. */
export function permissionRules(access: OutsideAccess, readOnly: boolean | undefined, cwd: string): PermissionRule[] {
  if (readOnly) {
    return [
      { action: 'edit', resource: '*', effect: 'deny' },
      { action: 'shell', resource: '*', effect: 'deny' },
      { action: 'webfetch', resource: '*', effect: 'deny' },
    ];
  }
  if (access === 'full') return [{ action: '*', resource: '*', effect: 'allow' }];
  const folder = cwd.replace(/\/+$/, '');
  return [
    { action: 'read', resource: '*', effect: 'allow' },
    // A file in the folder is named by its path from there; one outside it is an `external_directory` as well, which asks.
    { action: 'edit', resource: '*', effect: 'allow' },
    { action: 'shell', resource: '*', effect: 'allow' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
    { action: 'external_directory', resource: `${folder}/**`, effect: 'allow' },
    { action: 'webfetch', resource: '*', effect: 'ask' },
  ];
}

/** Gives a free port on 127.0.0.1 for the server; there is a small race, which the start-up check reports. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

interface Server {
  proc: AgentProcess;
  base: string;
  auth: string;
  folder: string;
  stop(): Promise<void>;
}

interface Reply {
  status: number;
  body: unknown;
}

async function request(server: Server, method: string, path: string, body?: unknown): Promise<Reply> {
  const response = await fetch(`${server.base}${path}`, {
    method,
    headers: { authorization: server.auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    // Not JSON: kept as text, and any error built from it says so.
  }
  return { status: response.status, body: parsed };
}

/** Starts the program's server with a random password in its environment, and waits until it answers. */
async function startServer(program: OpenCodeProgram, cwd: string): Promise<Server> {
  const port = await freePort();
  const password = randomBytes(24).toString('base64url');
  const auth = `Basic ${Buffer.from(`${USER}:${password}`).toString('base64')}`;
  const proc = new AgentProcess({
    command: program.command,
    args: [...program.lead, 'serve', '--hostname', '127.0.0.1', '--port', String(port)],
    cwd,
    env: { OPENCODE_SERVER_PASSWORD: password },
    onLine: () => undefined,
  });
  const server: Server = {
    proc,
    base: `http://127.0.0.1:${port}`,
    auth,
    folder: cwd,
    stop: () => proc.stop(),
  };
  const deadline = Date.now() + READY_MS;
  let exited = false;
  void proc.ended.then(() => (exited = true));
  while (!exited && Date.now() < deadline) {
    try {
      const info = await request(server, 'GET', '/api/info');
      if (info.status === 200) return server;
    } catch {
      // Not listening yet.
    }
    await sleep(150);
  }
  await proc.stop();
  throw new Error(exited ? `OpenCode stopped before it was ready: ${proc.errors.slice(-400)}` : 'OpenCode did not start its server in time.');
}

/** A reply's error, in words, from the structured body when there is one. */
function errorText(body: unknown, status: number): string {
  if (isObj(body)) {
    const message = firstStr(body.message, isObj(body.error) ? body.error.message : undefined);
    if (message) return message;
  }
  return `OpenCode answered ${status}.`;
}

/** The cause from structured fields only: the status code, never the words of the error. */
function causeOf(status: number | undefined): OutsideTurn['cause'] {
  if (status === 401 || status === 403) return 'signed_out';
  if (status === 429) return 'allowance_used';
  if (status !== undefined && status >= 500) return 'outage';
  return undefined;
}

/** A model as `provider/model`, which is how the models list names them. */
function modelRef(model: string): { id: string; providerID: string } | undefined {
  const slash = model.indexOf('/');
  if (slash <= 0 || slash === model.length - 1) return undefined;
  return { providerID: model.slice(0, slash), id: model.slice(slash + 1) };
}

function formAnswer(fields: unknown[], text: string | undefined): Json {
  const fieldList = fields.filter(isObj);
  const field = fieldList.find((item) => item.required === true) ?? fieldList[0];
  const key = str(field?.key);
  if (!field || !key) return {};
  const type = str(field.type);
  const value: unknown =
    type === 'multiselect' ? (text ?? '').split(',').map((part) => part.trim()).filter(Boolean) : type === 'boolean' ? /^(y|yes|true)$/i.test(text ?? '') : type === 'number' || type === 'integer' ? Number(text) : text ?? '';
  return { answer: { [key]: value } };
}

interface Step {
  usage: OutsideUsage;
}

interface Turn {
  text: string;
  assistant?: string;
  started: boolean;
  /** One entry per model call, keyed by its event id so a repeated event counts once. */
  steps: Map<string, Step>;
  settled: boolean;
  resolve: (outcome: OutsideTurn) => void;
  promise: Promise<OutsideTurn>;
}

function newTurn(): Turn {
  let resolve: (outcome: OutsideTurn) => void = () => undefined;
  const promise = new Promise<OutsideTurn>((done) => (resolve = done));
  return { text: '', started: false, steps: new Map(), settled: false, resolve, promise };
}

/** The session a live event belongs to, when it names one. */
function sessionOf(data: Json): string | undefined {
  return firstStr(data.sessionID, isObj(data.form) ? data.form.sessionID : undefined);
}

class OpenCodeSession implements OutsideSession {
  private turn: Turn | undefined;
  private readonly asks = new Map<string, { kind: OutsideAsk['kind']; sessionID: string; fields?: unknown[] }>();
  private readonly tools = new Map<string, string>();
  private model: string | undefined;
  private readonly events = new AbortController();
  private closed = false;
  private connected: () => void = () => undefined;
  readonly ready: Promise<void>;

  constructor(
    private readonly server: Server,
    private sid: string,
    private readonly input: OutsideOpen,
  ) {
    this.model = input.model;
    this.ready = new Promise<void>((resolve) => (this.connected = resolve));
    this.subscribe();
    input.signal?.addEventListener('abort', () => void this.interrupt(), { once: true });
    void server.proc.ended.then(() => {
      if (this.closed) return;
      const said = server.proc.errors.slice(-400).trim();
      this.finish('failed', said ? `OpenCode stopped: ${said}` : 'OpenCode stopped during the turn.');
    });
  }

  get id(): string {
    return this.sid;
  }

  async send(text: string): Promise<OutsideTurn> {
    if (this.closed) throw new Error('This OpenCode session is closed.');
    if (this.turn) throw new Error('A turn is already running. Use steer to add to it.');
    const turn = newTurn();
    this.turn = turn;
    try {
      const reply = await request(this.server, 'POST', `/api/session/${encodeURIComponent(this.sid)}/prompt`, { text });
      if (reply.status >= 300) this.finish('failed', errorText(reply.body, reply.status), causeOf(reply.status));
    } catch {
      this.finish('failed', 'OpenCode did not accept the message.');
    }
    return turn.promise;
  }

  async steer(text: string): Promise<'now' | 'next'> {
    if (this.closed || !this.turn) return 'next';
    // `steer` is read before the next model call.
    const answer = await request(this.server, 'POST', `/api/session/${encodeURIComponent(this.sid)}/prompt`, { text, delivery: 'steer' });
    return answer.status < 300 ? 'now' : 'next';
  }

  async interrupt(): Promise<void> {
    const turn = this.turn;
    if (!turn) return;
    try {
      await request(this.server, 'POST', `/api/session/${encodeURIComponent(this.sid)}/interrupt`);
    } catch {
      // The turn ends below either way; the server may already be gone.
    }
    this.finish('stopped', turn.text);
  }

  async answer(id: string, answer: { allow: boolean; text?: string }): Promise<void> {
    const ask = this.asks.get(id);
    if (!ask) throw new Error('No open question with that id.');
    const session = encodeURIComponent(ask.sessionID);
    const item = encodeURIComponent(id);
    const reply =
      ask.kind === 'permission'
        ? await request(this.server, 'POST', `/api/session/${session}/permission/${item}/reply`, answer.allow ? { decision: 'once', ...(answer.text ? { message: answer.text } : {}) } : { decision: 'reject', message: answer.text })
        : answer.allow
          ? await request(this.server, 'POST', `/api/session/${session}/form/${item}/reply`, formAnswer(ask.fields ?? [], answer.text))
          : await request(this.server, 'DELETE', `/api/session/${session}/form/${item}`);
    if (reply.status >= 300) throw new Error(errorText(reply.body, reply.status));
    this.asks.delete(id);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.events.abort();
    if (this.turn) this.finish('stopped', this.turn.text);
    await this.server.stop();
  }

  /** Follows the server's event stream for this session. A dropped stream is retried a few times, then the turn fails. */
  private subscribe(): void {
    void (async () => {
      for (let attempt = 0; attempt < SSE_RETRIES && !this.events.signal.aborted; attempt++) {
        try {
          const response = await fetch(`${this.server.base}/api/event`, { headers: { authorization: this.server.auth, accept: 'text/event-stream' }, signal: this.events.signal });
          if (!response.ok || !response.body) throw new Error(`events ${response.status}`);
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let rest = '';
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            rest += decoder.decode(chunk.value, { stream: true });
            const lines = rest.split('\n');
            rest = lines.pop() ?? '';
            for (const line of lines) {
              if (!line.startsWith('data:')) continue;
              this.receive(line.slice(5).trim());
            }
          }
        } catch {
          if (this.events.signal.aborted) return;
          await sleep(300);
        }
      }
      if (!this.events.signal.aborted && this.turn) this.finish('failed', 'OpenCode stopped sending its events.');
    })();
  }

  private receive(raw: string): void {
    try {
      const event: unknown = JSON.parse(raw);
      if (!isObj(event)) return;
      const type = str(event.type) ?? '';
      if (type === 'server.connected') return this.connected();
      if (isObj(event.data)) this.dispatch(type, event.data, str(event.id) ?? '');
    } catch {
      // A line that is not an event of a shape read here is ignored, never fatal.
    }
  }

  private dispatch(type: string, data: Json, eventId: string): void {
    const sid = sessionOf(data);
    if (sid !== this.sid) return;
    const turn = this.turn;
    const output = (content: unknown) => (Array.isArray(content) ? content.map((part) => (isObj(part) ? str(part.text) ?? '' : '')).join('') : '');
    switch (type) {
      case 'session.execution.started':
        if (turn) turn.started = true;
        return;
      case 'session.step.started': {
        if (isObj(data.model)) {
          const provider = str(data.model.providerID);
          const id = str(data.model.id);
          if (provider && id) this.model = `${provider}/${id}`;
        }
        return;
      }
      case 'session.text.delta': {
        const delta = str(data.delta) ?? '';
        if (!turn) return;
        const assistant = str(data.assistantMessageID);
        const newMessage = assistant !== turn.assistant;
        turn.assistant = assistant;
        turn.text = newMessage ? delta : `${turn.text}${delta}`;
        this.input.onSignal({ type: 'text', text: delta, ...(newMessage ? { newMessage: true } : {}) });
        return;
      }
      case 'session.reasoning.delta': {
        const delta = str(data.delta);
        if (turn && delta) this.input.onSignal({ type: 'reasoning', text: delta });
        return;
      }
      case 'session.tool.input.started': {
        const id = str(data.id);
        const name = str(data.name);
        if (id && name) this.tools.set(id, name);
        return;
      }
      case 'session.tool.called':
        if (!turn) return;
        this.input.onSignal({ type: 'tool_start', id: str(data.id) ?? '', tool: this.tools.get(str(data.id) ?? '') ?? 'tool', input: isObj(data.input) ? data.input : {} });
        return;
      case 'session.tool.success':
        if (turn) this.input.onSignal({ type: 'tool_end', id: str(data.id) ?? '', output: output(data.content), failed: false });
        return;
      case 'session.tool.failed': {
        const error = isObj(data.error) ? str(data.error.message) : undefined;
        if (turn) this.input.onSignal({ type: 'tool_end', id: str(data.id) ?? '', output: output(data.content) || error || '', failed: true });
        return;
      }
      case 'session.step.ended': {
        if (!turn) return;
        const tokens = isObj(data.tokens) ? data.tokens : undefined;
        const usage: OutsideUsage = {};
        const input = num(tokens?.input);
        const outputTokens = num(tokens?.output);
        const cached = isObj(tokens?.cache) ? num(tokens.cache.read) : undefined;
        // What came from the cache is not in its input figure.
        if (input !== undefined) usage.inputTokens = input + (cached ?? 0);
        if (outputTokens !== undefined) usage.outputTokens = outputTokens;
        if (cached !== undefined) usage.cachedTokens = cached;
        if (Object.keys(usage).length) turn.steps.set(eventId || `step-${turn.steps.size}`, { usage });
        return;
      }
      case 'session.execution.succeeded':
        if (turn) this.finish('done', turn.text);
        return;
      case 'session.execution.failed': {
        const error = isObj(data.error) ? data.error : undefined;
        if (turn) this.finish('failed', firstStr(error?.message) ?? 'OpenCode failed.', causeOf(num(error?.status)));
        return;
      }
      case 'session.execution.interrupted':
        if (turn) this.finish('stopped', turn.text);
        return;
      case 'session.idle':
        // Fallback for a turn that started and then went quiet without its own end event.
        if (turn?.started) this.finish('done', turn.text);
        return;
      case 'permission.asked': {
        const id = str(data.id);
        if (!id) return;
        const resources = Array.isArray(data.resources) ? data.resources.filter((item): item is string => typeof item === 'string') : [];
        this.asks.set(id, { kind: 'permission', sessionID: this.sid });
        this.input.onSignal({
          type: 'ask',
          ask: {
            id,
            kind: 'permission',
            title: `Allow ${str(data.action) ?? 'an action'}?`,
            ...(resources.length || str(data.message) ? { detail: str(data.message) ?? resources.join(', ') } : {}),
            options: ['once', 'always', 'reject'],
          },
        });
        return;
      }
      case 'form.created': {
        const form = isObj(data.form) ? data.form : undefined;
        const id = str(form?.id);
        if (!form || !id) return;
        const fields = Array.isArray(form.fields) ? form.fields : [];
        this.asks.set(id, { kind: 'question', sessionID: this.sid, fields });
        const first = fields.find(isObj);
        const options = first && Array.isArray(first.options) ? first.options.filter(isObj).map((option) => firstStr(option.label) ?? '').filter(Boolean) : undefined;
        const labels = fields.filter(isObj).map((field) => firstStr(field.title, field.key) ?? '').filter(Boolean);
        this.input.onSignal({
          type: 'ask',
          ask: { id, kind: 'question', title: firstStr(form.title) ?? 'Question', questions: fields.filter(isObj).map((field) => ({ question: firstStr(field.title, field.key) ?? firstStr(form.title) ?? 'Question', options: (Array.isArray(field.options) ? field.options.filter(isObj) : []).flatMap((option) => { const label = firstStr(option.label); return label ? [{ label }] : []; }) })), ...(labels.length ? { detail: labels.join(', ') } : {}), ...(options?.length ? { options } : {}) },
        });
        return;
      }
      default:
        return;
    }
  }

  private finish(end: OutsideTurn['end'], text: string, cause?: OutsideTurn['cause']): void {
    const turn = this.turn;
    if (!turn || turn.settled) return;
    turn.settled = true;
    this.turn = undefined;
    // One usage record for the reply: every model call counted once. Nothing is sent when no call reported tokens.
    const parts = [...turn.steps.values()].map((step) => step.usage);
    if (parts.length) {
      const total: OutsideUsage = {};
      for (const part of parts) {
        if (part.inputTokens !== undefined) total.inputTokens = (total.inputTokens ?? 0) + part.inputTokens;
        if (part.outputTokens !== undefined) total.outputTokens = (total.outputTokens ?? 0) + part.outputTokens;
        if (part.cachedTokens !== undefined) total.cachedTokens = (total.cachedTokens ?? 0) + part.cachedTokens;
      }
      if (this.model) total.model = this.model;
      this.input.onSignal({ type: 'usage', usage: total });
    }
    turn.resolve({ end, text, ...(cause ? { cause } : {}) });
  }
}

/** Starts the OpenCode adapter. `program` is for tests; by default the app's own CLI is used. */
export function opencodeAgent(program?: OpenCodeProgram): OutsideAgent {
  const resolve = async (): Promise<OpenCodeProgram | null> => {
    if (program) return program;
    const command = await findProgram([APP_CLI]);
    return command ? { command, lead: [] } : null;
  };
  /**
   * A short-lived server for reads (models, limits), started in an empty scratch folder so the person's own projects are
   * not touched. It is stopped and its folder removed before the answer is returned.
   */
  const withServer = async <T>(found: OpenCodeProgram, use: (server: Server) => Promise<T>): Promise<T> => {
    const scratch = await mkdtemp(path.join(os.tmpdir(), 'codoptic-opencode-'));
    try {
      const server = await startServer(found, scratch);
      try {
        return await use(server);
      } finally {
        await server.stop();
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };

  return {
    id: 'opencode',
    name: 'OpenCode',

    async status(): Promise<OutsideStatus> {
      const found = await resolve();
      if (!found) return { installed: false, signedIn: null, problem: 'OpenCode is not installed.', signInCommand: 'opencode auth login' };
      const version = /(\d+\.\d+\.\d+)/.exec((await askProgram(found.command, [...found.lead, '--version'])).out)?.[1];
      // `--standalone` keeps the check from starting OpenCode's background service. Only the count of entries is read.
      const listed = await askProgram(found.command, [...found.lead, '--standalone', 'auth', 'list', '--format', 'json']);
      let signedIn: boolean | null = null;
      if (listed.code === 0) {
        try {
          const parsed: unknown = JSON.parse(listed.out);
          if (Array.isArray(parsed)) signedIn = parsed.length > 0;
        } catch {
          signedIn = null;
        }
      }
      return {
        installed: true,
        version,
        signedIn,
        signInCommand: 'opencode auth login',
        ...(signedIn === false ? { problem: 'No OpenCode account is signed in. Run opencode auth login in a terminal.' } : {}),
      };
    },

    async models(): Promise<Array<{ id: string; name: string }>> {
      const found = await resolve();
      if (!found) return [];
      return withServer(found, async (server) => {
        let reply = await request(server, 'GET', '/api/model');
        // The list fills in after the server has started: at first it is there and empty.
        for (let tries = 0; tries < 12 && reply.status === 200 && isObj(reply.body) && Array.isArray(reply.body.data) && !reply.body.data.length; tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          reply = await request(server, 'GET', '/api/model');
        }
        if (reply.status !== 200 || !isObj(reply.body) || !Array.isArray(reply.body.data)) return [];
        return reply.body.data.filter(isObj).flatMap((model) => {
          const providerID = str(model.providerID);
          const modelID = firstStr(model.modelID, model.id);
          if (!providerID || !modelID) return [];
          return [{ id: `${providerID}/${modelID}`, name: firstStr(model.name) ?? modelID }];
        });
      });
    },

    async allowance(): Promise<Allowance | null> {
      const found = await resolve();
      if (!found) return null;
      return withServer(found, async (server) => {
        const reply = await request(server, 'GET', `/api/experimental/usage/limits?location%5Bdirectory%5D=${encodeURIComponent(server.folder)}`);
        if (reply.status !== 200 || !isObj(reply.body) || !isObj(reply.body.data)) return null;
        const data = reply.body.data;
        const windows: AllowanceWindow[] = [];
        const go = isObj(data.go) ? data.go : undefined;
        for (const [name, key] of [['Rolling', 'rolling'], ['Weekly', 'weekly'], ['Monthly', 'monthly']] as const) {
          const meter = go && isObj(go[key]) ? (go[key] as Json) : undefined;
          const percent = num(meter?.percent);
          if (!meter || percent === undefined) continue;
          const resetsAt = num(meter.resetsAt);
          windows.push({ name, usedPercent: Math.min(100, Math.max(0, percent)), ...(resetsAt !== undefined ? { resetsAt } : {}) });
        }
        // Budgets are money the program reports for its own console; shown as what is left, in dollars.
        const budget = Array.isArray(data.budgets) ? data.budgets.filter(isObj).find((item) => num(item.limit) !== undefined) : undefined;
        const left = budget ? (num(budget.limit) ?? 0) - (num(budget.spent) ?? 0) : undefined;
        const credit = left !== undefined ? `$${left.toFixed(2)}` : undefined;
        if (!windows.length && credit === undefined) return null;
        return { windows, ...(credit !== undefined ? { credit } : {}), readAt: Date.now() };
      });
    },

    async open(input: OutsideOpen): Promise<OutsideSession> {
      const found = await resolve();
      if (!found) throw new Error('OpenCode is not installed.');
      const server = await startServer(found, input.cwd);
      try {
        let sid: string | undefined;
        if (input.resume) {
          const existing = await request(server, 'GET', `/api/session/${encodeURIComponent(input.resume)}`);
          if (existing.status === 200) sid = input.resume;
        }
        if (!sid) {
          const model = input.model ? modelRef(input.model) : undefined;
          const created = await request(server, 'POST', '/api/session', {
            title: 'Codoptic',
            location: { directory: input.cwd },
            permissions: permissionRules(input.access, input.readOnly, input.cwd),
            ...(input.readOnly ? { agent: 'plan' } : {}),
            ...(model ? { model } : {}),
          });
          const data = isObj(created.body) && isObj(created.body.data) ? created.body.data : undefined;
          sid = data ? str(data.id) : undefined;
          if (created.status >= 300 || !sid) throw new Error(errorText(created.body, created.status));
        }
        const session = new OpenCodeSession(server, sid, input);
        input.onSignal({ type: 'session', id: sid });
        await within(READY_MS, session.ready);
        return session;
      } catch (error) {
        await server.stop();
        throw error;
      }
    },
  };
}

export const opencode: OutsideAgent = opencodeAgent();
