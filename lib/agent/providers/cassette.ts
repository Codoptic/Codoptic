/**
 * Record and replay of model turns, so whole-run tests need no live quota.
 *
 * Off by default. Turned on only by environment (CODOPTIC_RECORD_DIR, CODOPTIC_REPLAY_FILE) or by test
 * code calling `withCassette`. No request, header or UI setting can reach it.
 *
 * A cassette is JSONL: one line per model turn with a fingerprint of the request (roles, tool names and
 * normalised text, never ids, timestamps or absolute paths), the stream events, and the final turn or the
 * error. Replay answers turns by fingerprint, so concurrent helpers match their own turns whatever order
 * they arrive in.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecretText, redactSecretsDeep } from '../../security/secrets';
import type { ChatMessage, ChatWithToolsStreamEvent, ToolSpec } from './types';

export const CASSETTE_VERSION = 1;

/** What a turn asked for, after normalising. Stored in each recorded line so a mismatch can say what differs. */
export interface RequestShape {
  model: string;
  toolChoice: string | null;
  thinking: string | null;
  tools: Array<{ name: string; schema: string }>;
  messages: MessageShape[];
}

export interface MessageShape {
  role: string;
  /** Hash of the normalised message. Equal hashes mean equal messages. */
  sha: string;
  /** The first characters of the normalised text, so a person can read a mismatch. */
  preview: string;
  toolCalls: string[];
  toolResults: number;
}

export interface TurnInput {
  model: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  toolChoice?: 'auto' | 'none' | 'required';
  thinking?: 'off' | 'on';
}

export interface DescribedTurn {
  fingerprint: string;
  /** What the model has done so far in this conversation and which tools it has: unchanged by an edit to a prompt or a tool's description. */
  path: string;
  shape: RequestShape;
}

export interface CassetteEntry {
  v: number;
  seq: number;
  fingerprint: string;
  path?: string;
  shape: RequestShape;
  events?: ChatWithToolsStreamEvent[];
  error?: { name: string; message: string; props: Record<string, string | number | boolean> };
}

const PREVIEW_CHARS = 120;

// ---- Normalising -------------------------------------------------------------------------------

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ISO_TIME_RE = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g;
const LONG_NUMBER_RE = /\b\d{10,}\b/g;
const DURATION_RE = /\b\d+(?:\.\d+)?\s?(?:ms|µs|s)\b/g;
const ABS_PATH_RE = /\/(?:Users|home|private|var|tmp|Volumes|opt|root)\/[^\s"'`<>()[\]{},;]*/g;

/**
 * Makes text stable across machines and runs: this checkout's and the temp dir's absolute paths, timestamps,
 * UUIDs, durations and epoch-sized numbers are replaced by placeholders. Secrets are redacted first.
 */
export function normaliseText(raw: string, env: NodeJS.ProcessEnv = process.env): string {
  let text = redactSecretText(raw, env);
  // Longest root first so a temp dir under the working directory is replaced as a whole.
  // Every root becomes the same placeholder, so one file reads the same on any machine.
  const roots = [process.cwd(), os.tmpdir()].sort((a, b) => b.length - a.length);
  for (const root of roots) {
    if (root.length > 1) text = text.split(root).join('<path>');
  }
  return text
    .replace(/^Today is .*$/gm, 'Today is <date>')
    .replace(UUID_RE, '<uuid>')
    .replace(ISO_TIME_RE, '<time>')
    .replace(DURATION_RE, '<duration>')
    .replace(LONG_NUMBER_RE, '<number>')
    .replace(ABS_PATH_RE, '<path>');
}

/** JSON with object keys sorted, so equal values always serialise the same way. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value)) ?? 'null';
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function messageShape(message: ChatMessage, env: NodeJS.ProcessEnv): MessageShape {
  const content = normaliseText(message.content ?? '', env);
  const toolCalls = (message.toolCalls ?? []).map((call) => ({
    name: call.name,
    input: normaliseText(stableStringify(call.input), env),
  }));
  const toolResults = (message.toolResults ?? []).map((result) => ({
    content: normaliseText(result.content ?? '', env),
    isError: Boolean(result.isError),
    refused: result.refused ?? null,
    images: result.images?.length ?? 0,
  }));
  // A person's pictures count in the fingerprint (a turn with a picture is not the same turn without one), but their bytes never go in.
  const pictures = message.images?.length ?? 0;
  const sha = sha256(
    stableStringify({ role: message.role, content, toolCalls, toolResults, harness: message.harness ?? null, ...(pictures ? { pictures } : {}) }),
  );
  // A tool turn has no text of its own: show its results so a mismatch can be read.
  const shown = content || toolResults.map((result) => result.content).join(' | ');
  return {
    role: message.role,
    sha,
    preview: shown.slice(0, PREVIEW_CHARS),
    toolCalls: toolCalls.map((call) => call.name),
    toolResults: toolResults.length,
  };
}

/** The fingerprint and shape of a turn's request. Ids, timestamps and absolute paths do not change it. */
export function describeTurn(input: TurnInput, env: NodeJS.ProcessEnv = process.env): DescribedTurn {
  const shape: RequestShape = {
    model: input.model,
    toolChoice: input.toolChoice ?? null,
    thinking: input.thinking ?? null,
    tools: input.tools.map((tool) => ({
      name: tool.name,
      schema: sha256(normaliseText(stableStringify(tool.inputSchema), env)),
    })),
    messages: input.messages.map((message) => messageShape(message, env)),
  };
  const fingerprint = sha256(
    stableStringify({
      model: shape.model,
      toolChoice: shape.toolChoice,
      thinking: shape.thinking,
      tools: shape.tools,
      messages: shape.messages.map((message) => message.sha),
    }),
  );
  const path = sha256(
    stableStringify({
      tools: input.tools.map((tool) => tool.name).sort(),
      done: input.messages
        .filter((message) => message.role === 'assistant')
        .map((message) => ({ text: normaliseText(message.content ?? '', env), calls: (message.toolCalls ?? []).map((call) => [call.name, normaliseText(stableStringify(call.input), env)]) })),
    }),
  );
  return { fingerprint, path, shape };
}

/** The first way two request shapes differ, in words a person can act on. Null when they do not differ. */
export function firstDifference(recorded: RequestShape, current: RequestShape): string | null {
  if (recorded.model !== current.model) return `model: recorded "${recorded.model}", now "${current.model}"`;
  if (recorded.toolChoice !== current.toolChoice) return `tool choice: recorded ${recorded.toolChoice}, now ${current.toolChoice}`;
  if (recorded.thinking !== current.thinking) return `thinking: recorded ${recorded.thinking}, now ${current.thinking}`;
  const recordedTools = recorded.tools.map((tool) => tool.name).join(', ');
  const currentTools = current.tools.map((tool) => tool.name).join(', ');
  if (recordedTools !== currentTools) return `tools: recorded [${recordedTools}], now [${currentTools}]`;
  for (const [index, tool] of current.tools.entries()) {
    if (recorded.tools[index]?.schema !== tool.schema) return `tool "${tool.name}" input schema changed`;
  }
  const shared = Math.min(recorded.messages.length, current.messages.length);
  for (let index = 0; index < shared; index += 1) {
    const before = recorded.messages[index];
    const now = current.messages[index];
    if (!before || !now) break;
    if (before.role !== now.role) return `messages[${index}] role: recorded ${before.role}, now ${now.role}`;
    if (before.sha === now.sha) continue;
    if (stableStringify(before.toolCalls) !== stableStringify(now.toolCalls)) {
      return `messages[${index}] (${now.role}) tool calls: recorded [${before.toolCalls.join(', ')}], now [${now.toolCalls.join(', ')}]`;
    }
    return `messages[${index}] (${now.role}) text differs: recorded "${before.preview}", now "${now.preview}"`;
  }
  if (recorded.messages.length !== current.messages.length) {
    return `message count: recorded ${recorded.messages.length}, now ${current.messages.length} (first extra or missing at messages[${shared}])`;
  }
  return null;
}

// ---- Recording ---------------------------------------------------------------------------------

const seqByFile = new Map<string, number>();

/** The next turn number in a cassette. A file that no longer exists starts again at 1. */
function nextSeq(file: string): number {
  const cached = seqByFile.get(file);
  const exists = existsSync(file);
  const before = !exists ? 0 : cached ?? readCassetteLines(file).length;
  const seq = before + 1;
  seqByFile.set(file, seq);
  return seq;
}

function readCassetteLines(file: string): string[] {
  return readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '');
}

function appendEntry(file: string, entry: CassetteEntry): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // The mode applies when the file is created; a cassette holds model text and tool output, so only its owner reads it.
  appendFileSync(file, `${JSON.stringify(redactSecretsDeep(entry))}\n`, { mode: 0o600 });
}

function errorProps(error: unknown): Record<string, string | number | boolean> {
  const props: Record<string, string | number | boolean> = {};
  if (!error || typeof error !== 'object') return props;
  for (const [key, value] of Object.entries(error)) {
    if (key === 'name' || key === 'message' || key === 'stack') continue;
    if (['string', 'number', 'boolean'].includes(typeof value)) props[key] = value as string | number | boolean;
  }
  return props;
}

/**
 * Passes a live turn through and appends it to the cassette once it ends. A cancelled turn is not recorded:
 * it is not an answer the model gave.
 */
export async function* recordTurn(
  file: string,
  described: DescribedTurn,
  live: AsyncGenerator<ChatWithToolsStreamEvent>,
): AsyncGenerator<ChatWithToolsStreamEvent> {
  const events: ChatWithToolsStreamEvent[] = [];
  try {
    for await (const event of live) {
      events.push(event);
      yield event;
    }
  } catch (err) {
    const name = (err as { name?: unknown })?.name;
    if (name !== 'AbortError') {
      appendEntry(file, {
        v: CASSETTE_VERSION,
        seq: nextSeq(file),
        fingerprint: described.fingerprint,
        path: described.path,
        shape: described.shape,
        error: {
          name: typeof name === 'string' ? name : 'Error',
          message: String((err as Error)?.message ?? err),
          props: errorProps(err),
        },
      });
    }
    throw err;
  }
  appendEntry(file, {
    v: CASSETTE_VERSION,
    seq: nextSeq(file),
    fingerprint: described.fingerprint,
        path: described.path,
    shape: described.shape,
    events,
  });
}

// ---- Replaying ---------------------------------------------------------------------------------

export function loadCassette(file: string): CassetteEntry[] {
  return readCassetteLines(file).map((line, index) => {
    let entry: CassetteEntry;
    try {
      entry = JSON.parse(line) as CassetteEntry;
    } catch {
      throw new Error(`Cassette ${path.basename(file)} line ${index + 1} is not valid JSON.`);
    }
    if (entry.v !== CASSETTE_VERSION || typeof entry.fingerprint !== 'string' || !entry.shape) {
      throw new Error(`Cassette ${path.basename(file)} line ${index + 1} is not a version ${CASSETTE_VERSION} recorded turn.`);
    }
    return entry;
  });
}

/**
 * Answers turns from a loaded cassette. Each turn takes the first unused recorded turn with the same
 * fingerprint, so helpers running at the same time are matched by their own requests.
 */
export class CassetteReplayer {
  private readonly pending: CassetteEntry[];
  private readonly total: number;
  private turn = 0;

  constructor(
    readonly file: string,
    entries: CassetteEntry[],
    /** 'path' also accepts a turn at the same point of the same conversation whose prompts were reworded since. */
    private readonly match: 'exact' | 'path' = 'exact',
  ) {
    this.pending = [...entries];
    this.total = entries.length;
  }

  /** Recorded turns not yet answered. A complete replay ends at zero. */
  unused(): number {
    return this.pending.length;
  }

  take(described: DescribedTurn): CassetteEntry {
    this.turn += 1;
    const label = `Replay turn ${this.turn} (${path.basename(this.file)})`;
    const index = this.pending.findIndex((entry) => entry.fingerprint === described.fingerprint);
    if (index >= 0) return this.pending.splice(index, 1)[0] as CassetteEntry;
    const samePath = this.match === 'path' ? this.pending.findIndex((entry) => entry.path === described.path) : -1;
    if (samePath >= 0) return this.pending.splice(samePath, 1)[0] as CassetteEntry;
    const nearest = this.pending.find(sameTools(described)) ?? this.pending[0];
    if (!nearest) {
      throw new Error(`${label} has no recorded answer: the cassette holds ${this.total} turns and all are used.`);
    }
    const difference = firstDifference(nearest.shape, described.shape) ?? 'the requests have the same shape but different text';
    throw new Error(
      `${label} does not match the request. Nearest unused recorded turn is #${nearest.seq}. First difference: ${difference}. ` +
        'Re-record the cassette if the change is intended.',
    );
  }
}

function sameTools(described: DescribedTurn): (entry: CassetteEntry) => boolean {
  const names = described.shape.tools.map((tool) => tool.name).join(',');
  return (entry) => entry.shape.tools.map((tool) => tool.name).join(',') === names;
}

export function replayTurn(entry: CassetteEntry): AsyncGenerator<ChatWithToolsStreamEvent> {
  return (async function* replay() {
    for (const event of entry.events ?? []) yield event;
    if (entry.error) {
      const error = new Error(entry.error.message) as Error & Record<string, unknown>;
      error.name = entry.error.name;
      Object.assign(error, entry.error.props);
      throw error;
    }
  })();
}

// ---- Choosing a transport ----------------------------------------------------------------------

export type TurnTransport =
  | { kind: 'live' }
  | { kind: 'record'; file: string }
  | { kind: 'replay'; replayer: CassetteReplayer };

export type CassetteScope = { record: string } | { replay: string; match?: 'exact' | 'path' };

interface ScopeState {
  record?: string;
  replayer?: CassetteReplayer;
}

const scopeStore = new AsyncLocalStorage<ScopeState>();
const envReplayers = new Map<string, CassetteReplayer>();
let envRecordFile: string | undefined;

/**
 * Runs `fn` with turns recorded to, or replayed from, one cassette. For test code only: nothing in the
 * request path calls it.
 */
export function withCassette<T>(scope: CassetteScope, fn: () => Promise<T>): Promise<T> {
  if ('record' in scope) return scopeStore.run({ record: path.resolve(scope.record) }, fn);
  const file = path.resolve(scope.replay);
  return scopeStore.run({ replayer: new CassetteReplayer(file, loadCassette(file), scope.match) }, fn);
}

/** Which transport a turn uses. Reads the environment on every call, so an unset variable costs nothing. */
export function turnTransport(env: NodeJS.ProcessEnv = process.env): TurnTransport {
  const scoped = scopeStore.getStore();
  if (scoped?.replayer) return { kind: 'replay', replayer: scoped.replayer };
  if (scoped?.record) return { kind: 'record', file: scoped.record };

  const replayFile = env.CODOPTIC_REPLAY_FILE?.trim();
  const recordDir = env.CODOPTIC_RECORD_DIR?.trim();
  if (replayFile && recordDir) {
    throw new Error('Set CODOPTIC_REPLAY_FILE or CODOPTIC_RECORD_DIR, not both.');
  }
  if (replayFile) {
    const file = path.resolve(replayFile);
    let replayer = envReplayers.get(file);
    if (!replayer) {
      replayer = new CassetteReplayer(file, loadCassette(file));
      envReplayers.set(file, replayer);
    }
    return { kind: 'replay', replayer };
  }
  if (recordDir) {
    // One cassette per process: its name carries the start time and pid, so runs never share a file.
    envRecordFile ??= path.join(
      path.resolve(recordDir),
      `cassette-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.jsonl`,
    );
    return { kind: 'record', file: envRecordFile };
  }
  return { kind: 'live' };
}
