import { spawn, type ChildProcess } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import { MessageReader, encodeMessage } from './jsonRpc';

/**
 * A small Language Server Protocol client over stdio, enough for edit diagnostics and code navigation.
 *
 * The server is started without the parent's environment (only the few variables a program needs to run, plus what
 * the caller passes), so API tokens and secrets in Codoptic's own environment never reach it. It runs in its own
 * process group and is stopped as a group, because servers start helpers (gopls runs `go`, for instance).
 * Positions in and out are one-based lines and columns; the protocol's are zero-based.
 */
export interface LspLaunch {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  /** How long to wait for `initialize` before giving up on the server. */
  initTimeoutMs?: number;
  initializationOptions?: Record<string, unknown>;
}

export type LspSeverity = 'error' | 'warning' | 'info' | 'hint';
export interface LspDiagnostic {
  line: number;
  column: number;
  severity: LspSeverity;
  message: string;
  code?: string;
  source?: string;
}
export interface LspLocation {
  file: string;
  line: number;
  column: number;
}
export interface LspSymbol {
  name: string;
  kind: string;
  line: number;
  column: number;
}
export interface LspCaller {
  name: string;
  file: string;
  line: number;
  column: number;
}
export interface LspWorkspaceSymbol extends LspSymbol {
  file: string;
}
/** One file's part of a rename: the 0-based text edits the server asks for, as the server sends them. */
export interface LspFileEdits {
  file: string;
  edits: Array<{ startLine: number; startCharacter: number; endLine: number; endCharacter: number; newText: string }>;
}

const SEVERITY: Record<number, LspSeverity> = { 1: 'error', 2: 'warning', 3: 'info', 4: 'hint' };
const SYMBOL_KIND: Record<number, string> = {
  1: 'file', 2: 'module', 3: 'namespace', 4: 'package', 5: 'class', 6: 'method', 7: 'property', 8: 'field', 9: 'constructor',
  10: 'enum', 11: 'interface', 12: 'function', 13: 'variable', 14: 'constant', 15: 'string', 16: 'number', 17: 'boolean', 18: 'array',
  19: 'object', 20: 'key', 21: 'null', 22: 'enum member', 23: 'struct', 24: 'event', 25: 'operator', 26: 'type parameter',
};
const MAX_STDERR = 8 * 1024;
const QUIET_MS = 120;
/** Documents kept open in one server. Past this the least recently synced is closed, so a long session does not grow the server's memory with every file it ever edited (QA2 LSP-5). */
export const MAX_OPEN_DOCUMENTS = 64;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}
interface Position {
  line: number;
  character: number;
}
interface Range {
  start: Position;
  end: Position;
}
/** The command by which typescript-language-server passes a question on to TypeScript's own server. */
const TSSERVER_COMMAND = 'typescript.tsserverRequest';
interface TsserverDiagnostic {
  start?: { line: number; offset: number };
  text?: string;
  code?: number;
  category?: string;
  source?: string;
}
interface DocState {
  version: number;
  published?: { items: LspDiagnostic[]; at: number };
  /** The version of the last text we sent, so a late publication for an older version is ignored. */
  waiters: Array<() => void>;
}

function toDiagnostic(raw: Record<string, unknown>): LspDiagnostic {
  const range = raw.range as Range | undefined;
  const code = raw.code;
  return {
    line: (range?.start.line ?? 0) + 1,
    column: (range?.start.character ?? 0) + 1,
    severity: SEVERITY[Number(raw.severity)] ?? 'error',
    message: String(raw.message ?? '').trim(),
    ...(code !== undefined && code !== null ? { code: String(code) } : {}),
    ...(typeof raw.source === 'string' ? { source: raw.source } : {}),
  };
}

/** The files and text edits of a WorkspaceEdit, in either of the two shapes servers send. Non-file URIs are dropped. */
export function workspaceEditFiles(raw: unknown): LspFileEdits[] {
  const edit = (raw ?? {}) as { changes?: Record<string, unknown[]>; documentChanges?: Array<{ textDocument?: { uri?: string }; edits?: unknown[] }> };
  const byFile = new Map<string, LspFileEdits['edits']>();
  const add = (uri: string | undefined, edits: unknown[] | undefined) => {
    if (!uri?.startsWith('file:') || !Array.isArray(edits)) return;
    let file: string;
    try {
      file = fileURLToPath(uri);
    } catch {
      return;
    }
    const list = byFile.get(file) ?? [];
    for (const item of edits as Array<{ range?: Range; newText?: string }>) {
      if (!item.range) continue;
      list.push({ startLine: item.range.start.line, startCharacter: item.range.start.character, endLine: item.range.end.line, endCharacter: item.range.end.character, newText: item.newText ?? '' });
    }
    byFile.set(file, list);
  };
  for (const [uri, edits] of Object.entries(edit.changes ?? {})) add(uri, edits);
  for (const change of edit.documentChanges ?? []) add(change.textDocument?.uri, change.edits);
  return Array.from(byFile, ([file, edits]) => ({ file, edits }));
}

function toLocation(raw: unknown): LspLocation | null {
  const item = raw as { uri?: string; targetUri?: string; range?: Range; targetSelectionRange?: Range } | null;
  const uri = item?.targetUri ?? item?.uri;
  const range = item?.targetSelectionRange ?? item?.range;
  if (!uri || !range || !uri.startsWith('file:')) return null;
  try {
    return { file: fileURLToPath(uri), line: range.start.line + 1, column: range.start.character + 1 };
  } catch {
    return null;
  }
}

function hoverText(contents: unknown): string {
  if (!contents) return '';
  if (typeof contents === 'string') return contents;
  if (Array.isArray(contents)) return contents.map(hoverText).filter(Boolean).join('\n\n');
  const item = contents as { value?: unknown; language?: string };
  if (typeof item.value === 'string') return item.language ? `\`\`\`${item.language}\n${item.value}\n\`\`\`` : item.value;
  return '';
}

export class LspClient {
  private readonly reader = new MessageReader();
  private readonly pending = new Map<number, Pending>();
  private answersTsserver = false;
  private readonly docs = new Map<string, DocState>();
  private nextId = 1;
  private exited = false;
  private closing = false;
  /** What the server said it can do, from its initialize answer. Unknown (null) when it said nothing. */
  private serverCapabilities: Record<string, unknown> | null = null;
  private stderrTail = '';
  private exitListeners: Array<() => void> = [];

  private constructor(private readonly child: ChildProcess, private readonly rootUri: string) {
    child.stdout?.on('data', (chunk: Buffer) => {
      for (const message of this.reader.push(chunk)) this.dispatch(message as Record<string, unknown>);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-MAX_STDERR);
    });
    child.stdin?.on('error', () => undefined);
    child.on('exit', () => this.onExit());
    child.on('error', () => this.onExit());
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get stderr(): string {
    return this.stderrTail;
  }

  isAlive(): boolean {
    return !this.exited;
  }

  static async start(launch: LspLaunch): Promise<LspClient> {
    const child = spawn(launch.command, launch.args, {
      cwd: launch.cwd,
      env: { ...getDefaultEnvironment(), ...(launch.env ?? {}) } as NodeJS.ProcessEnv,
      detached: process.platform !== 'win32',
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', (error) => reject(new Error(`the language server could not start: ${error.message}`)));
    });
    const rootUri = pathToFileURL(launch.cwd).href;
    const client = new LspClient(child, rootUri);
    try {
      const initialized = await client.request(
        'initialize',
        {
          processId: process.pid,
          clientInfo: { name: 'codoptic' },
          rootUri,
          workspaceFolders: [{ uri: rootUri, name: 'project' }],
          ...(launch.initializationOptions ? { initializationOptions: launch.initializationOptions } : {}),
          capabilities: {
            general: { positionEncodings: ['utf-16'] },
            textDocument: {
              synchronization: { didSave: false, dynamicRegistration: false },
              publishDiagnostics: { versionSupport: true },
              definition: { linkSupport: true },
              references: {},
              hover: { contentFormat: ['markdown', 'plaintext'] },
              documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            },
            workspace: { configuration: true, workspaceFolders: true },
          },
        },
        launch.initTimeoutMs ?? 15_000,
        'the language server did not start (initialize timed out)',
      );
      client.serverCapabilities = (initialized as { capabilities?: Record<string, unknown> } | null)?.capabilities ?? null;
      const commands = (client.serverCapabilities?.executeCommandProvider as { commands?: unknown[] } | undefined)?.commands;
      client.answersTsserver = Array.isArray(commands) && commands.includes(TSSERVER_COMMAND);
      client.notify('initialized', {});
    } catch (error) {
      await client.close();
      throw error;
    }
    return client;
  }

  private dispatch(message: Record<string, unknown>): void {
    const id = message.id;
    const method = message.method;
    if (typeof method === 'string') {
      if (id !== undefined && id !== null) this.answerServerRequest(id, method, message.params);
      else this.onNotification(method, message.params);
      return;
    }
    if (typeof id === 'number') {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      const error = message.error as { message?: string } | undefined;
      if (error) pending.reject(new Error(error.message || 'the language server returned an error'));
      else pending.resolve(message.result);
    }
  }

  /** Servers ask the client for settings and to register capabilities; answer so they do not wait on us. */
  private answerServerRequest(id: unknown, method: string, params: unknown): void {
    let result: unknown = null;
    if (method === 'workspace/configuration') result = ((params as { items?: unknown[] })?.items ?? []).map(() => null);
    else if (method === 'workspace/workspaceFolders') result = [{ uri: this.rootUri, name: 'project' }];
    this.write({ jsonrpc: '2.0', id, result });
  }

  private onNotification(method: string, params: unknown): void {
    if (method !== 'textDocument/publishDiagnostics') return;
    const body = params as { uri?: string; version?: number; diagnostics?: Array<Record<string, unknown>> };
    if (!body.uri) return;
    const doc = this.docs.get(body.uri);
    if (!doc) return;
    // A publication for an older version of the text is stale.
    if (typeof body.version === 'number' && body.version < doc.version) return;
    doc.published = { items: (body.diagnostics ?? []).map(toDiagnostic), at: Date.now() };
    for (const wake of doc.waiters.splice(0)) wake();
  }

  private write(message: unknown): void {
    if (this.exited || !this.child.stdin?.writable) return;
    this.child.stdin.write(encodeMessage(message));
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  request(method: string, params: unknown, timeoutMs = 10_000, timeoutMessage?: string): Promise<unknown> {
    if (this.exited) return Promise.reject(new Error('the language server is not running (it exited)'));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(timeoutMessage ?? `the language server did not answer ${method} in ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  private onExit(): void {
    if (this.exited) return;
    this.exited = true;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('the language server exited'));
      this.pending.delete(id);
    }
    for (const doc of this.docs.values()) for (const wake of doc.waiters.splice(0)) wake();
    for (const listener of this.exitListeners.splice(0)) listener();
  }

  /**
   * Send the file's text (open on first sight, a full-text change after) and wait for the diagnostics the server
   * publishes for it. `settled` is false when none arrived in time or the server died: that means "unknown", never
   * "clean". After the first publication a short quiet period lets a server that publishes twice (empty, then real)
   * finish.
   */
  async syncAndDiagnose(
    file: string,
    text: string,
    languageId: string,
    options: { waitMs: number },
  ): Promise<{ settled: boolean; items: LspDiagnostic[] }> {
    if (this.exited) return { settled: false, items: [] };
    const uri = pathToFileURL(file).href;
    let doc = this.docs.get(uri);
    const sentAt = Date.now();
    if (!doc) {
      doc = { version: 1, waiters: [] };
      this.docs.set(uri, doc);
      this.notify('textDocument/didOpen', { textDocument: { uri, languageId, version: 1, text } });
      this.closeOldestDocuments(uri);
    } else {
      // Most recently synced goes last, so the first key is always the one to close.
      this.docs.delete(uri);
      this.docs.set(uri, doc);
      doc.version += 1;
      doc.published = undefined;
      this.notify('textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] });
    }
    const state = doc;
    // A server that can be asked is asked: this one publishes nothing for a file that was clean and still is, so waiting for
    // it cost every clean JavaScript edit 8 s, and after three of them the check was switched off as slow.
    if (this.answersTsserver && options.waitMs > 1) {
      const items = await this.askTsserver(file, options.waitMs);
      if (items) return { settled: true, items };
    }
    const deadline = sentAt + options.waitMs;
    for (;;) {
      const now = Date.now();
      if (state.published && now - state.published.at >= QUIET_MS) break;
      if (now >= deadline || this.exited) break;
      const wakeIn = state.published ? Math.max(1, QUIET_MS - (now - state.published.at)) : deadline - now;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(wakeIn, deadline - now));
        state.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    if (!state.published) return { settled: false, items: [] };
    return { settled: true, items: state.published.items };
  }

  /** Syntax and type errors of an open file, asked for by name. Null when the server does not answer in time. */
  private async askTsserver(file: string, waitMs: number): Promise<LspDiagnostic[] | null> {
    const ask = async (command: string) => {
      const answer = (await this.request('workspace/executeCommand', { command: TSSERVER_COMMAND, arguments: [command, { file }] }, waitMs)) as { type?: string; success?: boolean; body?: TsserverDiagnostic[] } | null;
      if (answer?.type !== 'response' || answer.success === false || !Array.isArray(answer.body)) throw new Error(`no answer to ${command}`);
      return answer.body;
    };
    try {
      const found = await Promise.all([ask('syntacticDiagnosticsSync'), ask('semanticDiagnosticsSync')]);
      return found.flat().map((item) => ({
        line: item.start?.line ?? 1,
        column: item.start?.offset ?? 1,
        severity: item.category === 'warning' ? 'warning' : item.category === 'suggestion' ? 'hint' : 'error',
        message: String(item.text ?? '').trim(),
        ...(item.code !== undefined ? { code: String(item.code) } : {}),
        source: item.source ?? 'typescript',
      }));
    } catch {
      return null;
    }
  }

  /** Make sure the server has this text, without waiting for diagnostics. */
  async sync(file: string, text: string, languageId: string): Promise<void> {
    await this.syncAndDiagnose(file, text, languageId, { waitMs: 1 });
  }

  private position(file: string, line: number, column: number) {
    return { textDocument: { uri: pathToFileURL(file).href }, position: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) } };
  }

  async definition(file: string, line: number, column: number): Promise<LspLocation[]> {
    const raw = await this.request('textDocument/definition', this.position(file, line, column));
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    return list.map(toLocation).filter((item): item is LspLocation => item !== null);
  }

  async references(file: string, line: number, column: number): Promise<LspLocation[]> {
    const raw = await this.request('textDocument/references', { ...this.position(file, line, column), context: { includeDeclaration: true } });
    return (Array.isArray(raw) ? raw : []).map(toLocation).filter((item): item is LspLocation => item !== null);
  }

  /** Whether the server offers a feature (such as renameProvider). A server that said nothing is asked anyway. */
  supports(capability: string): boolean {
    return this.serverCapabilities ? Boolean(this.serverCapabilities[capability]) : true;
  }

  async implementations(file: string, line: number, column: number): Promise<LspLocation[]> {
    const raw = await this.request('textDocument/implementation', this.position(file, line, column));
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    return list.map(toLocation).filter((item): item is LspLocation => item !== null);
  }

  /** The server's plan for renaming the symbol: the files and text edits, nothing written. */
  async rename(file: string, line: number, column: number, newName: string): Promise<LspFileEdits[]> {
    return workspaceEditFiles(await this.request('textDocument/rename', { ...this.position(file, line, column), newName }));
  }

  /** The places that call the function or method at this position (call hierarchy: one step up). */
  async callers(file: string, line: number, column: number): Promise<LspCaller[]> {
    const items = (await this.request('textDocument/prepareCallHierarchy', this.position(file, line, column))) as unknown[] | null;
    const callers: LspCaller[] = [];
    for (const item of Array.isArray(items) ? items.slice(0, 1) : []) {
      const incoming = (await this.request('callHierarchy/incomingCalls', { item })) as Array<{ from?: { name?: string; uri?: string; selectionRange?: Range; range?: Range } }> | null;
      for (const call of Array.isArray(incoming) ? incoming : []) {
        const location = toLocation({ uri: call.from?.uri, range: call.from?.selectionRange ?? call.from?.range });
        if (location && call.from?.name) callers.push({ name: call.from.name, ...location });
      }
    }
    return callers;
  }

  async workspaceSymbols(query: string): Promise<LspWorkspaceSymbol[]> {
    const raw = (await this.request('workspace/symbol', { query })) as Array<{ name?: string; kind?: number; location?: unknown }> | null;
    const out: LspWorkspaceSymbol[] = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      const location = toLocation(item.location);
      if (item.name && location) out.push({ name: item.name, kind: SYMBOL_KIND[item.kind ?? 0] ?? 'symbol', line: location.line, column: location.column, file: location.file });
    }
    return out;
  }

  async hover(file: string, line: number, column: number): Promise<string> {
    const raw = (await this.request('textDocument/hover', this.position(file, line, column))) as { contents?: unknown } | null;
    return hoverText(raw?.contents).trim();
  }

  async documentSymbols(file: string): Promise<LspSymbol[]> {
    const raw = await this.request('textDocument/documentSymbol', { textDocument: { uri: pathToFileURL(file).href } });
    const out: LspSymbol[] = [];
    const visit = (items: unknown[]) => {
      for (const item of items) {
        const symbol = item as { name?: string; kind?: number; selectionRange?: Range; range?: Range; location?: { range?: Range }; children?: unknown[] };
        const range = symbol.selectionRange ?? symbol.range ?? symbol.location?.range;
        if (symbol.name && range) out.push({ name: symbol.name, kind: SYMBOL_KIND[symbol.kind ?? 0] ?? 'symbol', line: range.start.line + 1, column: range.start.character + 1 });
        if (Array.isArray(symbol.children)) visit(symbol.children);
      }
    };
    if (Array.isArray(raw)) visit(raw);
    return out;
  }

  /** Closes the least recently synced documents until at most MAX_OPEN_DOCUMENTS remain, never the one just opened. */
  private closeOldestDocuments(keep: string): void {
    while (this.docs.size > MAX_OPEN_DOCUMENTS) {
      const oldest = this.docs.keys().next().value;
      if (oldest === undefined || oldest === keep) return;
      const doc = this.docs.get(oldest);
      this.docs.delete(oldest);
      for (const wake of doc?.waiters.splice(0) ?? []) wake();
      this.notify('textDocument/didClose', { textDocument: { uri: oldest } });
    }
  }

  /** Stop the server: ask it to shut down, then stop its whole process group. Safe to call twice. */
  async close(): Promise<void> {
    if (this.closing) {
      if (!this.exited) await new Promise<void>((resolve) => this.exitListeners.push(resolve));
      return;
    }
    this.closing = true;
    if (!this.exited) {
      try {
        await this.request('shutdown', null, 800);
        this.notify('exit', null);
      } catch {
        // It did not answer; it is stopped below.
      }
    }
    if (!this.exited) {
      const gone = new Promise<void>((resolve) => this.exitListeners.push(resolve));
      this.signal('SIGTERM');
      const killer = setTimeout(() => this.signal('SIGKILL'), 1500);
      await gone;
      clearTimeout(killer);
    }
    this.docs.clear();
  }

  private signal(signal: NodeJS.Signals): void {
    const pid = this.child.pid;
    if (!pid) return;
    try {
      if (process.platform !== 'win32') process.kill(-pid, signal);
      else this.child.kill(signal);
    } catch {
      try {
        this.child.kill(signal);
      } catch {
        // Already gone.
      }
    }
  }
}
