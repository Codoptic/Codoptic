/**
 * Codoptic as an agent inside an editor (Agent Client Protocol, version 1, over stdio). The editor starts `codoptic acp`;
 * this class answers its messages and turns each prompt into a run on the running Codoptic server.
 *
 *   initialize          protocol 1; no image, audio or embedded-text prompts; no session loading
 *   session/new         needs an absolute folder and a reachable server; the folder is the one the editor has open
 *   session/prompt      one run per prompt; its text streams back as session/update messages
 *   session/request_permission   an approval of the run, answered by the person in the editor
 *   session/cancel      stops the run; the prompt then returns stopReason "cancelled"
 *   fs/read_text_file   asked of the editor for a file the person attached, so unsaved text is what the agent sees
 *
 * Nothing but protocol messages is written to the output. Approvals are recorded in Codoptic exactly as the app records
 * them: an allow once, an allow for this run (only where the app allows that), or a reject.
 */
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeMessage, type FramedItem } from '../framing';
import { ExecState, readSse, type Approval, type RawEvent } from '../../code-space/cli/exec';
import { TurnTextJoiner } from './messageJoin';
import { BackendError, type CodopticBackend, type Decision } from './backend';
import { approvalView, toolCallTitle, toolDiffs, toolLocations } from './display';
import { StreamRedactor } from './streamRedact';

export const PROTOCOL_VERSION = 1;
const AGENT_VERSION = '1';
const PROBE_MS = 5_000;
const CANCEL_WAIT_MS = 3_000;
/** The most text of an attached file that goes to the model. Longer files are cut, and the prompt says so. */
const ATTACHED_CHARS = 200_000;

export const ERR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  /** No Codoptic server answers. The message says how to start it. */
  notRunning: -32010,
  /** The server refuses the API token. */
  refused: -32011,
  /** Another run holds the folder. */
  busy: -32012,
} as const;

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

type Json = Record<string, unknown>;
const isObj = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export interface AcpServerOptions {
  backend: CodopticBackend;
  /** Writes one line to the editor. Only protocol messages go here. */
  write: (line: string) => void;
  /** Scrubs a text before it leaves for the editor or the model. */
  redact: (value: string) => string;
  probeMs?: number;
}

interface Session {
  id: string;
  cwd: string;
  turn: Turn | null;
}

interface Turn {
  session: Session;
  controller: AbortController;
  cancelled: boolean;
  runId: string;
  /** The stop sent to the server, once: shared, so that everyone who waits for it waits for the same answer. */
  stop?: Promise<void>;
  /** Per approval id: facts the run's own event gave about it. */
  setup: Map<string, boolean>;
  /** Per approval id: the folder the command or step runs in, as the run's event names it. */
  cwds: Map<string, string>;
  asked: Set<string>;
}

interface EditorCall {
  resolve: (result: Json) => void;
  reject: (error: Error) => void;
}

/** The protocol's tool kinds, from a tool's name. Anything unknown is "other". */
export function toolKind(tool: string): string {
  const name = tool.toLowerCase();
  if (/run_command|shell|terminal|exec|bash/.test(name)) return 'execute';
  if (/search|grep|find/.test(name)) return 'search';
  if (/delete|remove/.test(name)) return 'delete';
  if (/move|rename/.test(name)) return 'move';
  if (/read|list|view|open|inspect/.test(name)) return 'read';
  if (/write|edit|patch|create|replace|apply/.test(name)) return 'edit';
  if (/fetch|web|http|url|browse/.test(name)) return 'fetch';
  return 'other';
}

/** Resolves after `ms`, unless cleared first: a wait that ends early must not leave its timer behind. */
function bounded(ms: number): { done: Promise<void>; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return { done, clear: () => clearTimeout(timer) };
}

const REJECT_REASON = 'The person declined this step in the editor. Do not retry it: find another way to do the job, or say in your final reply what was not done.';

export class AcpServer {
  private readonly sessions = new Map<string, Session>();
  /** Per session: the answer's text that is still held back for redaction (see streamRedact.ts). */
  private readonly streams = new Map<string, StreamRedactor>();
  /** Per session: files whose unsaved editor text differs from disk, named to the agent at the next prompt. */
  private readonly unsaved = new Map<string, Set<string>>();
  private readonly turns = new Set<Turn>();
  private readonly calls = new Map<number, EditorCall>();
  /** Requests still being answered, and stops still on their way: the editor's input ending waits for them. */
  private readonly inFlight = new Set<Promise<unknown>>();
  private nextCall = 1;
  private nextToolNumber = 1;
  private canReadFiles = false;
  private closed = false;

  constructor(private readonly options: AcpServerOptions) {}

  /** One framed item from the editor. Requests run side by side: a cancel or a second session is not held up by a prompt. */
  receive(item: FramedItem): void {
    if (item.kind === 'oversize') {
      this.reply(null, { error: { code: ERR.invalidRequest, message: 'That message is too large for Codoptic. Send a shorter prompt or attach the file instead.' } });
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(item.text);
    } catch {
      this.reply(null, { error: { code: ERR.parse, message: 'Parse error: the line is not JSON.' } });
      return;
    }
    if (!isObj(message)) {
      this.reply(null, { error: { code: ERR.invalidRequest, message: 'Invalid request: a message is a JSON object.' } });
      return;
    }
    const work = this.dispatch(message).catch((error: unknown) => {
      process.stderr.write(`codoptic acp: ${error instanceof Error ? error.message : String(error)}\n`);
    });
    this.inFlight.add(work);
    void work.finally(() => this.inFlight.delete(work));
  }

  private async dispatch(message: Json): Promise<void> {
    const hasId = message.id !== undefined && message.id !== null;
    if (hasId && typeof message.id !== 'number' && typeof message.id !== 'string') {
      this.reply(null, { error: { code: ERR.invalidRequest, message: 'Invalid request: the id must be a number or a string.' } });
      return;
    }
    if (typeof message.method !== 'string') {
      // The editor answering a call this server made (a permission, or a file read) carries a result or an error.
      const isAnswer = 'result' in message || 'error' in message;
      if (isAnswer && typeof message.id === 'number') this.answerCall(message.id, message);
      else if (hasId) this.reply(message.id as number | string, { error: { code: ERR.invalidRequest, message: 'Invalid request: no method.' } });
      return;
    }
    const params = isObj(message.params) ? message.params : {};
    if (!hasId) {
      // A notification: only session/cancel means anything to this agent.
      if (message.method === 'session/cancel') this.cancel(text(params.sessionId));
      return;
    }
    const id = message.id as number | string;
    try {
      const result = await this.route(message.method, params);
      this.reply(id, { result });
    } catch (error) {
      if (error instanceof RpcError) this.reply(id, { error: { code: error.code, message: error.message } });
      else this.reply(id, { error: { code: ERR.internal, message: this.options.redact(error instanceof Error ? error.message : 'The request failed.') } });
    }
  }

  private async route(method: string, params: Json): Promise<Json | null> {
    switch (method) {
      case 'initialize':
        return this.initialize(params);
      case 'session/new':
        return this.newSession(params);
      case 'session/prompt':
        return this.prompt(params);
      case 'session/cancel':
        this.cancel(text(params.sessionId));
        return null;
      default:
        throw new RpcError(`Method not found: ${method}`, ERR.methodNotFound);
    }
  }

  private initialize(params: Json): Json {
    const caps = isObj(params.clientCapabilities) ? params.clientCapabilities : {};
    const files = isObj(caps.fs) ? caps.fs : {};
    this.canReadFiles = files.readTextFile === true;
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false } },
      authMethods: [],
      agentInfo: { name: 'codoptic', title: 'Codoptic', version: AGENT_VERSION },
    };
  }

  private async newSession(params: Json): Promise<Json> {
    const cwd = text(params.cwd);
    if (!cwd || !path.isAbsolute(cwd)) throw new RpcError('The folder must be an absolute path.', ERR.invalidParams);
    const isFolder = await fs.stat(cwd).then((info) => info.isDirectory(), () => false);
    if (!isFolder) throw new RpcError('That folder does not exist on this Mac.', ERR.invalidParams);
    await this.probe();
    const id = `acp-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    this.sessions.set(id, { id, cwd: path.normalize(cwd), turn: null });
    return { sessionId: id };
  }

  /** Asks the server whether it answers, within a few seconds, so an editor is never left waiting on a dead server. */
  private async probe(): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.probeMs ?? PROBE_MS);
    try {
      await this.options.backend.probe(controller.signal);
    } catch (error) {
      if (error instanceof BackendError && error.kind === 'refused') throw new RpcError('Codoptic refused the API token. Start Codoptic again so it writes a new token file.', ERR.refused);
      throw new RpcError('Codoptic is not running. Start it with npm run dev or npm start in the Codoptic folder, then open the agent again.', ERR.notRunning);
    } finally {
      clearTimeout(timer);
    }
  }

  private async prompt(params: Json): Promise<Json> {
    const session = this.sessions.get(text(params.sessionId));
    if (!session) throw new RpcError('That session is not open. Start a new one.', ERR.invalidParams);
    if (session.turn) throw new RpcError('A prompt is already running in this session. Stop it first, or wait for it to finish.', ERR.invalidRequest);
    if (!Array.isArray(params.prompt)) throw new RpcError('The prompt must be a list of content blocks.', ERR.invalidParams);
    const parts: string[] = [];
    const attached: Array<{ uri: string; name: string }> = [];
    for (const block of params.prompt) {
      if (!isObj(block)) throw new RpcError('Each content block must be an object.', ERR.invalidParams);
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
      else if (block.type === 'resource_link' && typeof block.uri === 'string') attached.push({ uri: block.uri, name: text(block.name) || block.uri });
      else throw new RpcError(`This agent does not take ${text(block.type) || 'that'} content. Send text, or link a file.`, ERR.invalidParams);
    }
    for (const file of attached) parts.push(await this.attachment(session, file));
    // Files that had unsaved editor text during the last run are named to the agent, once, so it does not overwrite them.
    const noted = [...(this.unsaved.get(session.id) ?? [])];
    this.unsaved.delete(session.id);
    if (noted.length) parts.unshift(`Note: these files have unsaved text in the editor that differs from the disk copy. Work from the editor's text, and do not overwrite it: ${noted.join(', ')}.`);
    const content = parts.join('\n').trim();
    if (!content) throw new RpcError('The prompt is empty.', ERR.invalidParams);
    const turn: Turn = { session, controller: new AbortController(), cancelled: false, runId: '', setup: new Map(), cwds: new Map(), asked: new Set() };
    session.turn = turn;
    this.turns.add(turn);
    try {
      const creds = await this.options.backend.creds();
      const body = {
        sessionId: session.id,
        projectRoot: session.cwd,
        projectName: path.basename(session.cwd) || 'project',
        model: creds.model,
        providerId: creds.providerId,
        apiKey: creds.apiKey,
        ...(creds.endpoint ? { endpoint: creds.endpoint } : {}),
        messages: [{ role: 'user', content }],
        // One message per prompt: the server continues this session's saved conversation (see the schema).
        continuesSession: true,
        mode: 'code',
      };
      const stream = await this.options.backend.startTurn(body, turn.controller.signal);
      const state = new ExecState();
      // Messages of this turn are joined as the terminal prints them: a repeated final answer is not shown twice (messageJoin.ts).
      const joiner = new TurnTextJoiner();
      this.streams.set(session.id, new StreamRedactor(this.options.redact));
      try {
      for await (const raw of readSse(stream)) {
        this.noteApproval(turn, raw);
        const line = state.consume(raw);
        if (state.runId && !turn.runId) {
          turn.runId = state.runId;
          // A stop that came before the run's id was known is sent now that it is.
          if (turn.cancelled) void this.stopRun(turn);
        }
        if (raw.type === 'text_delta') {
          for (const piece of joiner.push((raw as { newMessage?: unknown }).newMessage === true, text(raw.delta))) this.show(session.id, { type: 'text', delta: piece });
        } else if (line) this.show(session.id, line);
        for (const approval of state.approvals) this.askAboutApproval(turn, approval);
        if (turn.cancelled) break;
      }
      } finally {
        for (const piece of joiner.end()) this.show(session.id, { type: 'text', delta: piece });
        // The held-back end of the answer goes out now, scrubbed, whatever ended the turn.
        const rest = this.streams.get(session.id)?.flush() ?? '';
        this.streams.delete(session.id);
        if (rest) this.notify(session.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: rest } });
      }
      if (turn.cancelled) return { stopReason: 'cancelled' };
      if (state.stop === 'run.failed' || (!state.stop && state.errorMessage)) throw new RpcError(this.options.redact(state.errorMessage || 'The run failed.'), ERR.internal);
      if (state.diffGate) this.say(session.id, 'The changes are ready. Open Codoptic to confirm them; nothing more is run until you do.');
      if (state.questions.length) this.say(session.id, 'Codoptic asked a question. Answer it in the next message, or in Codoptic.');
      return { stopReason: 'end_turn' };
    } catch (error) {
      if (turn.cancelled || turn.controller.signal.aborted) return { stopReason: 'cancelled' };
      if (error instanceof RpcError) throw error;
      if (error instanceof BackendError) {
        const code = error.kind === 'busy' ? ERR.busy : error.kind === 'refused' ? ERR.refused : error.kind === 'down' ? ERR.notRunning : ERR.internal;
        throw new RpcError(this.options.redact(error.message), code);
      }
      throw new RpcError(this.options.redact(error instanceof Error ? error.message : 'The run could not be read.'), ERR.internal);
    } finally {
      if (turn.cancelled) await this.stopRun(turn);
      session.turn = null;
      this.turns.delete(turn);
    }
  }

  /** The text of a file the person linked. The editor's copy is read when it offers that, so unsaved text is included. */
  private async attachment(session: Session, file: { uri: string; name: string }): Promise<string> {
    let abs: string;
    try {
      abs = file.uri.startsWith('file:') ? fileURLToPath(file.uri) : '';
    } catch {
      abs = '';
    }
    const inside = abs && (abs === session.cwd || abs.startsWith(`${session.cwd}${path.sep}`));
    if (!inside) return `[Linked file: ${this.options.redact(file.name)} (not inside the project, so its text is not sent)]`;
    const rel = this.options.redact(path.relative(session.cwd, abs));
    let body: string | null = await this.readThroughEditor(session, abs);
    let source = 'as it is in the editor, unsaved text included';
    if (body !== null) await this.noteIfUnsaved(session, abs, rel, body);
    if (body === null) {
      body = await fs.readFile(abs, 'utf8').catch(() => null);
      source = 'from disk';
    }
    if (body === null) return `[Linked file: ${rel} could not be read.]`;
    const cut = body.length > ATTACHED_CHARS;
    return `File ${rel} (${source}${cut ? ', cut short' : ''}):\n\`\`\`\n${this.options.redact(body.slice(0, ATTACHED_CHARS))}\n\`\`\``;
  }

  /** Notes a file whose unsaved editor text differs from the disk copy: one line in the chat, and the next prompt names it. */
  private async noteIfUnsaved(session: Session, abs: string, rel: string, editorText: string): Promise<void> {
    const disk = await fs.readFile(abs, 'utf8').catch(() => null);
    if (disk === null || disk === editorText) return;
    const set = this.unsaved.get(session.id) ?? new Set<string>();
    set.add(rel);
    this.unsaved.set(session.id, set);
    this.say(session.id, `${rel} has unsaved text in the editor that differs from the disk copy. Save or discard it before the agent edits that file, or the two will clash.`);
  }

  /** Before an edit is shown: the files it names are compared with the editor's text, when the editor can read them. */
  private async checkEditTargets(session: Session, tool: string, input: unknown): Promise<void> {
    if (!this.canReadFiles || (tool !== 'edit_file' && tool !== 'create_files')) return;
    for (const location of toolLocations(tool, input, session.cwd).slice(0, 20)) {
      const abs = location.path;
      if (abs !== session.cwd && !abs.startsWith(`${session.cwd}${path.sep}`)) continue;
      const editorText = await this.readThroughEditor(session, abs);
      if (editorText !== null) await this.noteIfUnsaved(session, abs, this.options.redact(path.relative(session.cwd, abs)), editorText);
    }
  }

  /** Asks the editor for a file's text. Null when the editor cannot, or refuses. */
  async readThroughEditor(session: Session, absolute: string): Promise<string | null> {
    if (!this.canReadFiles) return null;
    try {
      const result = await this.askEditor(session.id, 'fs/read_text_file', { sessionId: session.id, path: absolute });
      return typeof result.content === 'string' ? result.content : null;
    } catch {
      return null;
    }
  }

  private cancel(sessionId: string): void {
    const turn = this.sessions.get(sessionId)?.turn;
    if (!turn || turn.cancelled) return;
    turn.cancelled = true;
    turn.controller.abort();
    void this.stopRun(turn);
  }

  /**
   * Stops the run on the server, once. The run is the only thing that can hold an approval open. The same promise is
   * returned to every caller, and close() waits on it, so the process does not exit with the stop still on its way.
   */
  private stopRun(turn: Turn): Promise<void> {
    if (!turn.runId) return Promise.resolve();
    if (!turn.stop) {
      const wait = bounded(CANCEL_WAIT_MS);
      const stop = Promise.race([this.options.backend.cancel(turn.runId).catch(() => undefined), wait.done]).finally(wait.clear);
      turn.stop = stop;
      this.inFlight.add(stop);
      void stop.finally(() => this.inFlight.delete(stop));
    }
    return turn.stop;
  }

  /** The approval facts an event carries: whether it must be set up on the Mac, and whether it can be allowed for the run. */
  private noteApproval(turn: Turn, raw: RawEvent): void {
    const inner = raw.type === 'structured_event' ? (raw.event as { type?: string; payload?: Json } | undefined) : undefined;
    if (inner?.type !== 'tool.approval.required') return;
    const payload = inner.payload ?? {};
    const id = text(payload.toolCallId);
    if (!id) return;
    turn.setup.set(id, Boolean(payload.setup));
    turn.cwds.set(id, text(payload.cwd));
  }

  /** Puts an approval to the editor without holding up the stream: the run is parked until the answer comes. */
  private askAboutApproval(turn: Turn, approval: Approval): void {
    if (turn.asked.has(approval.toolCallId)) return;
    turn.asked.add(approval.toolCallId);
    void this.decideInEditor(turn, approval).catch((error: unknown) => {
      this.say(turn.session.id, `Could not record the answer for ${approval.tool.replace(/_/g, ' ')}: ${this.options.redact(error instanceof Error ? error.message : 'unknown error')}`);
    });
  }

  private async decideInEditor(turn: Turn, approval: Approval): Promise<void> {
    const sessionId = turn.session.id;
    const atMac = turn.setup.get(approval.toolCallId) === true;
    // What the app's card shows: the same text, and the same rule for whether the step can be allowed for the run. The rule is
    // read from the run's board, where the app takes it. When the board cannot be read, the run is not offered (the safe choice).
    const view = approvalView({ tool: approval.tool, input: approval.input, cwd: turn.cwds.get(approval.toolCallId), projectRoot: turn.session.cwd, reason: approval.reason ?? '', redact: this.options.redact });
    const scope = atMac ? 'no' : await this.options.backend.scopeOf(approval.toolCallId).catch(() => null);
    const offered = new Map<string, Decision>();
    if (!atMac) offered.set('allow_once', { approve: true, scope: 'once' });
    if (!atMac && !view.cut && (scope === 'site' || scope === 'action')) offered.set('allow_for_run', { approve: true, scope: 'session' });
    offered.set('reject_once', { approve: false, reason: REJECT_REASON });
    const options = [...offered.keys()].map((optionId) => ({
      optionId,
      name: optionId === 'allow_once' ? 'Allow once' : optionId === 'allow_for_run' ? 'Allow for this run' : 'Reject',
      kind: optionId === 'allow_once' ? 'allow_once' : optionId === 'allow_for_run' ? 'allow_always' : 'reject_once',
    }));
    const title = atMac ? `${view.title} (set up on your Mac: open Codoptic to answer)` : view.title;
    let answer: Json;
    try {
      answer = await this.askEditor(sessionId, 'session/request_permission', {
        sessionId,
        toolCall: { toolCallId: approval.toolCallId, title, kind: toolKind(approval.tool), status: 'pending', content: [{ type: 'content', content: { type: 'text', text: view.text } }] },
        options,
      });
    } catch {
      // The editor could not answer, so nothing is approved: the step is declined and the run goes on without it.
      answer = { outcome: { outcome: 'cancelled' } };
    }
    if (turn.cancelled) return;
    const outcome = isObj(answer.outcome) ? answer.outcome : {};
    const chosen = outcome.outcome === 'selected' ? text(outcome.optionId) : '';
    const decision = offered.get(chosen) ?? { approve: false, reason: REJECT_REASON };
    await this.options.backend.decide(approval.toolCallId, decision);
    this.notify(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: approval.toolCallId, status: decision.approve ? 'in_progress' : 'failed' });
  }

  /** Turns one of the run's events into the editor's update messages. */
  private show(sessionId: string, line: Record<string, unknown>): void {
    switch (line.type) {
      case 'text': {
        const delta = text(line.delta);
        // Held back until the next piece, so a key cut across two pieces is still found (see streamRedact.ts).
        const safe = delta ? (this.streams.get(sessionId)?.push(delta) ?? this.options.redact(delta)) : '';
        if (safe) this.notify(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: safe } });
        return;
      }
      case 'tool_use': {
        const tool = text(line.tool) || 'tool';
        const id = text(line.id) || `tool-${this.nextToolNumber++}`;
        const cwd = this.sessionCwd(sessionId);
        const session = this.sessions.get(sessionId);
        if (session) this.checkEditTargets(session, tool, line.input).catch(() => undefined);
        const diffs = toolDiffs(tool, line.input, cwd, this.options.redact);
        this.notify(sessionId, {
          sessionUpdate: 'tool_call',
          toolCallId: id,
          title: this.options.redact(toolCallTitle(tool, line.input)).slice(0, 300),
          kind: toolKind(tool),
          status: 'in_progress',
          ...(toolLocations(tool, line.input, cwd).length ? { locations: toolLocations(tool, line.input, cwd) } : {}),
          ...(diffs.length ? { content: diffs } : {}),
        });
        return;
      }
      case 'tool_result': {
        const output = text(line.output);
        this.notify(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: text(line.id) || `tool-${this.nextToolNumber - 1}`,
          status: line.is_error === true ? 'failed' : 'completed',
          ...(output ? { content: [{ type: 'content', content: { type: 'text', text: this.options.redact(output) } }] } : {}),
        });
        return;
      }
      case 'error':
        if (line.recoverable === true) this.say(sessionId, `Codoptic reported: ${this.options.redact(text(line.message))}`);
        return;
      default:
        return;
    }
  }

  private sessionCwd(sessionId: string): string {
    return this.sessions.get(sessionId)?.cwd ?? process.cwd();
  }

  private say(sessionId: string, message: string): void {
    this.notify(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } });
  }

  private notify(sessionId: string, update: Json): void {
    this.options.write(encodeMessage({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } }));
  }

  private reply(id: number | string | null, body: Json): void {
    this.options.write(encodeMessage({ jsonrpc: '2.0', id, ...body }));
  }

  /** A call to the editor. It rejects when the editor refuses or has gone. */
  private askEditor(sessionId: string, method: string, params: Json): Promise<Json> {
    if (this.closed) return Promise.reject(new Error('The editor has gone.'));
    const id = this.nextCall++;
    return new Promise<Json>((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.options.write(encodeMessage({ jsonrpc: '2.0', id, method, params: { ...params, sessionId } }));
    });
  }

  private answerCall(id: number, message: Json): void {
    const call = this.calls.get(id);
    if (!call) return;
    this.calls.delete(id);
    if (isObj(message.error)) call.reject(new Error(this.options.redact(text(message.error.message) || 'The editor refused.')));
    else call.resolve(isObj(message.result) ? message.result : {});
  }

  /**
   * The editor's input has ended. Answers already being worked on are written first, so a request sent just before the end
   * is not lost; then every run this editor started is stopped. Nothing is written after that.
   */
  async close(): Promise<void> {
    const wait = bounded(CANCEL_WAIT_MS);
    await Promise.race([Promise.allSettled([...this.inFlight]), wait.done]).finally(wait.clear);
    this.closed = true;
    for (const call of this.calls.values()) call.reject(new Error('The editor has gone.'));
    this.calls.clear();
    const stops: Promise<void>[] = [];
    for (const turn of this.turns) {
      turn.cancelled = true;
      turn.controller.abort();
      stops.push(this.stopRun(turn));
    }
    await Promise.all(stops);
  }
}
