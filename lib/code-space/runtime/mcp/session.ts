import { Client } from '@modelcontextprotocol/client';
import { capOutput, renderCallContent } from './output';
import { McpError } from './errors';
import type { FetchLike } from '@modelcontextprotocol/client';
import { MAX_DESCRIPTION_BYTES, MAX_TOOLS_PER_SERVER, schemaProblem } from './schemaLimits';
import { StdioProcessTransport } from './stdioTransport';
import { createBuiltinTransport } from './builtins';
import type { BuiltinServerSpec, HttpServerSpec, StdioServerSpec } from './configFile';
import { createPinnedFetch } from './ssrf';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { answerElicitation } from './elicitation';
import { readAnnotations, mcpToolReadsOnly, type McpToolAnnotations } from './annotations';
import { cardUriOf, isAppOnly, isAppVisible, isCardMime } from '@/lib/mcpApps/uri';
import { MAX_CARD_HTML_BYTES } from '@/lib/mcpApps/constants';

/**
 * One running MCP server, speaking the protocol through the official SDK client (MCP audit section 5, F4, F6, F7, F16).
 * Every request is guarded by the server's own timeout. A timed-out or crashed session is killed, never left running.
 * Session states: idle, ready, error (the child is gone or was killed), closed (closed on purpose).
 */

export type SessionState = 'idle' | 'ready' | 'error' | 'closed';

export interface DiscoveredTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
  /** The app view this tool opens (`_meta.ui.resourceUri`), when it declares one. Read at listing, never trusted further. */
  cardUri?: string;
  /** The app view may call this tool (visibility includes "app"). */
  appVisible?: boolean;
  /** Visible to the app view only: hidden from the model. */
  appOnly?: boolean;
}

export interface RejectedTool {
  name: string;
  code: string;
  reason: string;
}

export interface CallOptions {
  signal?: AbortSignal;
  onProgress?: (report: { progress: number; total?: number; message?: string }) => void;
  /** Answers a form question the server asks while this call runs. Without it, a question is declined. */
  onQuestion?: (request: { message: string; requestedSchema: unknown }) => Promise<{ action: 'accept'; content: Record<string, string | number | boolean> } | { action: 'decline' } | { action: 'cancel' }>;
}

/** How long a call has waited for the person's answers, how many questions are open now, and when the server last did anything for the call. */
interface QuestionClock {
  open: number;
  waited: number;
  /** Epoch milliseconds of the last progress report, or of the last answer the person gave. A call's own limit counts from here. */
  last: number;
  /** Whether the server has sent any progress for this call. A call that never reported is a silent hang. */
  progressed: boolean;
}

/**
 * The longest one tool call may run, however much progress it reports. A server that keeps sending progress is stopped here, and the
 * stop is a cancel: the server survives and the next call runs.
 */
export const MAX_CALL_MS = 10 * 60_000;

/**
 * How long a call may go without a progress report when the person's file gives no timeout for the server. Most servers never send
 * progress, so this is the window a plain call gets. A timeout the person set in the file is obeyed instead (spec.timeoutMs).
 * Starting and listing keep the spec's 30 seconds.
 */
export const CALL_WITHOUT_PROGRESS_MS = 5 * 60_000;

/** Starting, listing and reading are quick steps: whatever the file says, they stop after 120 s (audit round six). */
export const QUICK_STEP_MAX_MS = 120_000;
export function quickLimitMs(timeoutMs: number): number {
  return Math.min(timeoutMs, QUICK_STEP_MAX_MS);
}

/** The window one tool call gets between progress reports (or from its start, without any). */
export function callWindowOf(spec: { timeoutMs: number; timeoutDefaulted?: boolean }, silentMs: number = CALL_WITHOUT_PROGRESS_MS): number {
  return spec.timeoutDefaulted ? silentMs : spec.timeoutMs;
}

export interface CallOutcome {
  text: string;
  images?: Array<{ mediaType: string; data: string }>;
  links?: Array<{ uri: string; name: string }>;
  isError: boolean;
  truncated: boolean;
  originalBytes: number;
  /** The app view this call's tool declares, as a pointer for the chat; the view itself is read separately. */
  card?: string;
  /** The whole answer as the server wrote it, for the app view only: content, structured content, _meta and the error flag. */
  result?: CardToolResult;
}

/** The whole answer of a tool call, as the server wrote it. Its parts are the server's words: data, never instructions. */
export interface CardToolResult {
  content: unknown[];
  structuredContent?: unknown;
  _meta?: unknown;
  isError: boolean;
  /** Set when the kept answer was cut to fit the size limit: what was left out, in words the card can show. */
  note?: string;
}

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_LISTED = 200;
/** The provider as the run uses it; the sign-in fields are set by the loopback provider only. */
export type SessionAuthProvider = OAuthClientProvider & { markInsufficientScope?: (scope: string) => Promise<void> };
const CLIENT_INFO = { name: 'codoptic', version: '1.0.0' };

export class McpSession {
  state: SessionState = 'idle';
  private client?: Client;
  private transport?: Transport;
  private stdio?: StdioProcessTransport;
  private readonly inflight = new Set<(error: McpError) => void>();
  /** The first typed fault from the transport (for example a refused address), kept so it is reported, not a generic close. */
  private fault?: McpError;
  /** Set when a silent call ran past its limit and the server was killed for it. That is a timeout, not a crash. */
  killedByTimeout = false;

  constructor(
    readonly spec: StdioServerSpec | HttpServerSpec | BuiltinServerSpec,
    private readonly options: { cwd?: string; fetch?: FetchLike; authProvider?: SessionAuthProvider; onToolsChanged?: () => void; maxCallMs?: number; silentCallMs?: number } = {},
  ) {}

  /** The protocol revision the server agreed to, for example 2026-07-28 or 2025-11-25. Undefined before the connection is up. */
  get protocolVersion(): string | undefined {
    return this.client?.getNegotiatedProtocolVersion();
  }

  get pid(): number | undefined {
    return this.stdio?.pid;
  }

  get stderrTail(): string {
    return this.stdio?.stderr ?? '';
  }

  async start(): Promise<void> {
    if (this.state === 'ready') return;
    const transport = this.spec.transport === 'stdio' ? this.createStdio(this.spec) : this.spec.transport === 'builtin' ? createBuiltinTransport(this.spec) : this.createRemote(this.spec);
    this.transport = transport;
    // Form questions from the server are answered by elicitation.ts: refused or declined, never filled in.
    const client = new Client(CLIENT_INFO, { capabilities: { elicitation: { form: {} } } });
    // Auto: the newest revision is tried first (server/discover), and a server that only speaks the older handshake gets it unchanged.
    client.setVersionNegotiation({ mode: 'auto' });
    client.setRequestHandler('elicitation/create', async (request) => {
      // Asked during a call that has a question handler: the person answers it. Otherwise it is declined, as before.
      const ask = [...this.questionHandlers].at(-1);
      // Form mode only: a URL question is declined (no page is opened for the server).
      const params = request.params as { mode?: string; message?: unknown; requestedSchema?: unknown };
      if (!ask || params.mode === 'url') return { action: answerElicitation(request.params as { message?: unknown; requestedSchema?: unknown }).action };
      try {
        const outcome = await ask({ message: String(params.message ?? ''), requestedSchema: params.requestedSchema });
        return outcome.action === 'accept' ? { action: 'accept', content: outcome.content } : { action: outcome.action };
      } catch {
        return { action: 'decline' };
      }
    });
    this.client = client;
    client.onerror = (error) => {
      if (error instanceof McpError && error.code === 'mcp_message_too_large') this.abortInflight(error);
    };
    client.onclose = () => {
      if (this.state === 'ready') this.state = 'error';
      this.abortInflight(this.fault ?? new McpError('mcp_server_crashed', 'the server closed its connection'));
    };
    // The server says its tool list changed: the manager re-lists it. The notice carries no data, so nothing from it is trusted.
    client.setNotificationHandler('notifications/tools/list_changed', () => this.options.onToolsChanged?.());
    try {
      await this.guard(client.connect(transport), quickLimitMs(this.spec.timeoutMs), 'mcp_init_timeout');
      this.state = 'ready';
    } catch (error) {
      await this.kill();
      if (this.fault) throw this.fault;
      if (error instanceof McpError) throw error;
      // The server answered 401 and no valid token is stored: the person must sign in, and a run never starts that itself.
      if (error instanceof UnauthorizedError) throw new McpError('mcp_sign_in_required', 'needs sign-in: no valid sign-in is stored for this server');
      if (this.stdio?.isExited) throw new McpError('mcp_server_crashed', 'the server exited during startup');
      throw new McpError('mcp_init_failed', `the server did not complete startup: ${messageOf(error)}`);
    }
  }

  async listTools(): Promise<{ tools: DiscoveredTool[]; rejected: RejectedTool[] }> {
    const client = this.requireReady();
    const result = await this.guard(client.listTools(), quickLimitMs(this.spec.timeoutMs), 'mcp_list_timeout').catch((error) => {
      throw this.asCallError(error);
    });
    const tools: DiscoveredTool[] = [];
    const rejected: RejectedTool[] = [];
    let overflow = 0;
    for (const raw of result.tools) {
      if (tools.length >= MAX_TOOLS_PER_SERVER) {
        overflow += 1;
        continue;
      }
      const name = typeof raw.name === 'string' ? raw.name : '';
      if (!TOOL_NAME.test(name)) {
        rejected.push({ name: name.slice(0, 40), code: 'mcp_tool_name_invalid', reason: 'the tool name is not plain letters, digits, dot, dash or underscore' });
        continue;
      }
      const description = typeof raw.description === 'string' ? raw.description : '';
      if (Buffer.byteLength(description, 'utf8') > MAX_DESCRIPTION_BYTES) {
        rejected.push({ name, code: 'mcp_tool_description_too_large', reason: `the description is larger than ${MAX_DESCRIPTION_BYTES} bytes` });
        continue;
      }
      const schema = (raw.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>;
      const problem = schemaProblem(schema);
      if (problem) {
        rejected.push({ name, code: 'mcp_tool_schema_invalid', reason: problem });
        continue;
      }
      const meta = (raw as { _meta?: unknown })._meta;
      const cardUri = cardUriOf(meta);
      const appVisible = isAppVisible(meta);
      const appOnly = isAppOnly(meta);
      this.toolMeta.set(name, { cardUri, appVisible, appOnly, readOnly: mcpToolReadsOnly(readAnnotations(raw.annotations)) });
      tools.push({ name, description, inputSchema: schema, annotations: readAnnotations(raw.annotations), ...(cardUri ? { cardUri } : {}), ...(appVisible ? { appVisible } : {}), ...(appOnly ? { appOnly } : {}) });
    }
    if (overflow > 0) {
      rejected.push({ name: '', code: 'mcp_tools_over_limit', reason: `${overflow} more tools were not offered: one server may offer at most ${MAX_TOOLS_PER_SERVER}` });
    }
    return { tools, rejected };
  }

  /** What listing learned about each tool, for the app view's checks. Replaced at each listing. */
  private readonly toolMeta = new Map<string, { cardUri?: string; appVisible: boolean; appOnly: boolean; readOnly: boolean }>();

  /** The listing's facts about one tool, or undefined when the tool was not listed. */
  toolInfo(name: string): { cardUri?: string; appVisible: boolean; appOnly: boolean; readOnly: boolean } | undefined {
    return this.toolMeta.get(name);
  }

  /**
   * The text of an app view (a ui:// resource), read for a card. Only the app MIME type with HTML is returned, and only up to the
   * card size limit. Anything else is refused by name.
   */
  async readCardResource(uri: string): Promise<{ html: string; mimeType: string; csp?: unknown }> {
    const client = this.requireReady();
    const response = await this.guard(client.readResource({ uri }), quickLimitMs(this.spec.timeoutMs), 'mcp_call_timeout').catch((error) => {
      throw this.asCallError(error);
    });
    const part = response.contents[0] as { text?: unknown; mimeType?: unknown } | undefined;
    if (!part || response.contents.length !== 1 || typeof part.text !== 'string') throw new McpError('mcp_card_not_html', 'the app view is not one HTML page');
    if (!isCardMime(part.mimeType)) throw new McpError('mcp_card_not_html', 'the app view is not of the app view type');
    if (Buffer.byteLength(part.text, 'utf8') > MAX_CARD_HTML_BYTES) throw new McpError('mcp_card_too_large', 'the app view is too large');
    // The addresses the view declares (_meta.ui.csp): read here, and only approved by the person (lib/mcpApps/network.ts).
    const meta = (part as { _meta?: { ui?: { csp?: unknown } } })._meta;
    return { html: part.text, mimeType: String(part.mimeType), ...(meta?.ui?.csp !== undefined ? { csp: meta.ui.csp } : {}) };
  }

  /** The question handlers of the calls running now, newest last. A question names no call, so it goes to the newest one. */
  private readonly questionHandlers = new Set<NonNullable<CallOptions['onQuestion']>>();

  async callTool(name: string, args: Record<string, unknown>, options: CallOptions = {}): Promise<CallOutcome> {
    const client = this.requireReady();
    const onQuestion = options.onQuestion;
    const clock: QuestionClock = { open: 0, waited: 0, last: Date.now(), progressed: false };
    let since = 0;
    const ask: CallOptions['onQuestion'] = onQuestion && (async (request) => {
      if (clock.open === 0) since = Date.now();
      clock.open += 1;
      try {
        return await onQuestion(request);
      } finally {
        clock.open -= 1;
        if (clock.open === 0) clock.waited += Date.now() - since;
        // The person's answer is activity: the server's own limit starts again from it.
        clock.last = Date.now();
      }
    });
    if (ask) this.questionHandlers.add(ask);
    try {
      return await this.callToolWith(client, name, args, options, clock);
    } finally {
      if (ask) this.questionHandlers.delete(ask);
    }
  }

  /**
   * One tool call. A stop (`signal`) is sent to the server as notifications/cancelled by the SDK; progress reports from the server
   * go to `onProgress` and restart the call's own limit (the spec's timeout, counted from the last progress report). The whole call
   * is stopped at MAX_CALL_MS however much progress there is. A limit that fires after progress is a cancel: the server is alive,
   * so it keeps running and the next call runs on it. A call that never reported is a silent hang, and its server is killed, as before.
   */
  private async callToolWith(client: Client, name: string, args: Record<string, unknown>, options: CallOptions, clock: QuestionClock): Promise<CallOutcome> {
    const controller = new AbortController();
    const stopWithCaller = () => controller.abort();
    if (options.signal?.aborted) controller.abort();
    options.signal?.addEventListener('abort', stopWithCaller, { once: true });
    const ceilingMs = this.options.maxCallMs ?? MAX_CALL_MS;
    let response: Awaited<ReturnType<Client['callTool']>>;
    try {
      response = await this.guard(
        client.callTool({ name, arguments: args }, {
          signal: controller.signal,
          // With questions possible, or a progress ceiling, the limits below are the only ones: the SDK's own timer must not fire first.
          timeout: options.onQuestion ? 2_147_483_647 : ceilingMs + 5_000,
          onprogress: (report: { progress: number; total?: number; message?: string }) => {
            clock.last = Date.now();
            clock.progressed = true;
            options.onProgress?.(report);
          },
        }),
        callWindowOf(this.spec, this.options.silentCallMs),
        'mcp_call_timeout',
        clock,
        {
          ceilingMs,
          onLimit: () => {
            if (clock.progressed) {
              controller.abort();
              return;
            }
            this.killedByTimeout = true;
            void this.kill();
          },
        },
      );
    } catch (error) {
      if (options.signal?.aborted) throw new McpError('mcp_call_cancelled', 'the call was stopped');
      throw this.asCallError(error);
    } finally {
      options.signal?.removeEventListener('abort', stopWithCaller);
    }
    const parts = Array.isArray(response.content) ? response.content : [];
    const card = this.toolMeta.get(name)?.cardUri;
    const rendered = renderCallContent(parts, response.structuredContent, card);
    const whole = response as { structuredContent?: unknown; _meta?: unknown };
    const result: CardToolResult = { content: parts, isError: response.isError === true, ...(whole.structuredContent !== undefined ? { structuredContent: whole.structuredContent } : {}), ...(whole._meta !== undefined ? { _meta: whole._meta } : {}) };
    return { text: rendered.text, images: rendered.images, links: rendered.links, isError: response.isError === true, truncated: rendered.truncated, originalBytes: rendered.originalBytes, ...(rendered.card ? { card: rendered.card.uri, result } : {}) };
  }

  /** The resources a server offers, capped. Their text is a server's words: callers frame it as data. */
  async listResources(): Promise<Array<{ uri: string; name: string; description: string; mimeType: string }>> {
    const client = this.requireReady();
    const result = await this.guard(client.listResources(), quickLimitMs(this.spec.timeoutMs), 'mcp_list_timeout').catch((error) => {
      throw this.asCallError(error);
    });
    return result.resources.slice(0, MAX_LISTED).map((item) => ({
      uri: String(item.uri ?? '').slice(0, 512),
      name: String(item.name ?? '').slice(0, 200),
      description: String(item.description ?? '').slice(0, 400),
      mimeType: String(item.mimeType ?? '').slice(0, 100),
    }));
  }

  /** The text of one resource, capped; binary parts are named, not returned. */
  async readResource(uri: string): Promise<CallOutcome> {
    const client = this.requireReady();
    const response = await this.guard(client.readResource({ uri }), quickLimitMs(this.spec.timeoutMs), 'mcp_call_timeout').catch((error) => {
      throw this.asCallError(error);
    });
    const text = response.contents
      .map((part) => ('text' in part && typeof part.text === 'string' ? part.text : `[${'blob' in part ? 'binary' : 'unknown'} content omitted]`))
      .join('\n');
    const capped = capOutput(text);
    return { text: capped.text, isError: false, truncated: capped.truncated, originalBytes: capped.originalBytes };
  }

  async listPrompts(): Promise<Array<{ name: string; description: string; arguments: string[] }>> {
    const client = this.requireReady();
    const result = await this.guard(client.listPrompts(), quickLimitMs(this.spec.timeoutMs), 'mcp_list_timeout').catch((error) => {
      throw this.asCallError(error);
    });
    return result.prompts.slice(0, MAX_LISTED).map((item) => ({
      name: String(item.name ?? '').slice(0, 200),
      description: String(item.description ?? '').slice(0, 400),
      arguments: (item.arguments ?? []).slice(0, 20).map((argument) => String(argument.name ?? '').slice(0, 100)),
    }));
  }

  /** The messages a prompt expands to, as text, capped. The result is a server's words: callers frame it as data. */
  async getPrompt(name: string, args: Record<string, string>): Promise<CallOutcome> {
    const client = this.requireReady();
    const response = await this.guard(client.getPrompt({ name, arguments: args }), quickLimitMs(this.spec.timeoutMs), 'mcp_call_timeout').catch((error) => {
      throw this.asCallError(error);
    });
    const text = response.messages
      .map((message) => (message.content.type === 'text' ? message.content.text : `[${message.content.type} content omitted]`))
      .join('\n');
    const capped = capOutput(text);
    return { text: capped.text, isError: false, truncated: capped.truncated, originalBytes: capped.originalBytes };
  }

  async close(): Promise<void> {
    if (this.state === 'closed') return;
    this.state = 'closed';
    await this.kill();
  }

  private createStdio(spec: StdioServerSpec): StdioProcessTransport {
    const transport = new StdioProcessTransport({
      command: spec.command,
      args: spec.args,
      env: spec.env,
      cwd: this.options.cwd ?? process.cwd(),
    });
    this.stdio = transport;
    return transport;
  }

  /** Remote servers use the SDK's streamable HTTP transport over the pinned fetch; redirects are checked per hop. */
  private createRemote(spec: HttpServerSpec): StreamableHTTPClientTransport {
    return new StreamableHTTPClientTransport(new URL(spec.url), {
      requestInit: { headers: spec.headers },
      fetch: this.recordFaults(this.options.fetch ?? createPinnedFetch({ loopback: this.spec.scope === 'user' })),
      authProvider: this.options.authProvider ? this.signInAware(this.options.authProvider) : undefined,
      redirectPolicy: 'same-origin',
    });
  }

  /**
   * The SDK asks the provider to send the person to sign in when no valid token is stored. The SDK then closes the connection,
   * which would read as a crash, so the need is recorded here first and reported as a sign-in need.
   */
  private signInAware(provider: SessionAuthProvider): SessionAuthProvider {
    return new Proxy(provider, {
      get: (target, property) => {
        if (property === 'redirectToAuthorization') {
          return (url: URL) => {
            this.fault ??= new McpError('mcp_sign_in_required', 'needs sign-in: no valid sign-in is stored for this server');
            return target.redirectToAuthorization(url);
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
  }

  /**
   * Wraps the fetch so a typed refusal (an address, a scheme) is kept as the session's fault. A 403 insufficient_scope is taken
   * here, before the SDK's own step-up: the stored token lacks the scope, so the person is asked to sign in again for it (the
   * asked scope is kept), and the SDK does not retry on its own.
   */
  private recordFaults(fetchFn: FetchLike): FetchLike {
    return async (input, init) => {
      try {
        const response = await fetchFn(input, init);
        if (response.status === 403) {
          const challenge = response.headers.get('www-authenticate') ?? '';
          if (/error="?insufficient_scope"?/i.test(challenge)) {
            const scope = /scope="([^"]*)"/i.exec(challenge)?.[1] ?? '';
            await this.options.authProvider?.markInsufficientScope?.(scope);
            this.fault = new McpError('mcp_sign_in_required', `needs sign-in again for the scope ${scope || 'the server asked for'}`);
            throw this.fault;
          }
        }
        return response;
      } catch (error) {
        if (error instanceof McpError) this.fault = error;
        throw error;
      }
    };
  }

  private requireReady(): Client {
    if (this.state !== 'ready' || !this.client) throw new McpError('mcp_server_crashed', 'the server is not running');
    return this.client;
  }

  /** Races a request against its timeout and against transport-level aborts, so no request waits forever. */
  private async guard<T>(
    work: Promise<T>,
    ms: number,
    timeoutCode: string,
    clock?: QuestionClock,
    /** A call's limit: progress restarts the `ms` window, the whole call stops at `ceilingMs`, and a limit that fires calls `onLimit` (a cancel) instead of killing the server. */
    extend?: { ceilingMs: number; onLimit: () => void },
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort!: (error: McpError) => void;
    const aborted = new Promise<never>((_, reject) => {
      abort = reject;
    });
    this.inflight.add(abort);
    const timedOut = new Promise<never>((_, reject) => {
      const started = Date.now();
      const due = () => {
        const now = Date.now();
        // Time the person takes over a question is not the server's: it is given back, and nothing runs out while one is open.
        let left: number;
        if (extend && clock) {
          left = clock.open > 0 ? ms : Math.min(clock.last + ms - now, started + extend.ceilingMs + clock.waited - now);
        } else {
          left = clock ? (clock.open > 0 ? ms : ms - (now - started - clock.waited)) : 0;
        }
        if (left > 0) {
          timer = setTimeout(due, left);
          return;
        }
        if (extend) {
          const inAll = started + extend.ceilingMs + (clock?.waited ?? 0) <= now;
          reject(new McpError(timeoutCode, inAll ? `the server did not finish within ${extend.ceilingMs} ms` : `the server did not answer within ${ms} ms, and sent no progress in that time`));
          extend.onLimit();
          return;
        }
        reject(new McpError(timeoutCode, `the server did not answer within ${ms} ms`));
        void this.kill();
      };
      timer = setTimeout(due, ms);
    });
    try {
      return await Promise.race([work, timedOut, aborted]);
    } finally {
      if (timer) clearTimeout(timer);
      this.inflight.delete(abort);
    }
  }

  private abortInflight(error: McpError): void {
    for (const abort of [...this.inflight]) abort(error);
  }

  private asCallError(error: unknown): McpError {
    if (error instanceof McpError) return error;
    // A sign-in that expired during the run: the provider already asked to sign in, or the server answered 401 (audit F1).
    if (this.fault?.code === 'mcp_sign_in_required') return this.fault;
    if (error instanceof UnauthorizedError || messageOf(error) === 'Unauthorized') {
      return new McpError('mcp_sign_in_required', 'needs sign-in: the stored sign-in was refused');
    }
    if (this.stdio?.isExited) return new McpError('mcp_server_crashed', 'the server exited while a request was open');
    return new McpError('mcp_call_failed', messageOf(error));
  }

  private async kill(): Promise<void> {
    if (this.state !== 'closed') this.state = 'error';
    const transport = this.transport;
    if (transport) await transport.close();
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

