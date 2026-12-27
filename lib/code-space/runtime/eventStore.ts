import { constants as fsConstants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecretText } from '@/lib/security/secrets';
import type { StoredAgentEvent } from '@/lib/code-space/domain';
import { createAgentEvent, encodeSseEvent, type AgentEvent, type AgentEventType } from './events';
import { SSE_KEEPALIVE_FRAME, SSE_KEEPALIVE_MS } from './safeSseWriter';
import { withFileLock } from './fileLock';

type EventSubscriber = (event: StoredAgentEvent) => void;

const SECRET_KEY_PATTERN = /(api[_-]?key|token|secret|password|authorization|cookie|private[_-]?key)/i;

export interface EventStore {
  append<TPayload>(event: AgentEvent<TPayload>): Promise<StoredAgentEvent<TPayload>>;
  emit<TPayload>(input: {
    type: AgentEventType;
    projectId?: string;
    sessionId?: string;
    runId?: string;
    payload: TPayload;
  }): Promise<StoredAgentEvent<TPayload>>;
  /** A run's events in order. With `after`, only those with a higher sequence, and sealed segments wholly before it are not read. */
  list(runId: string, after?: number): Promise<StoredAgentEvent[]>;
  subscribe(runId: string, subscriber: EventSubscriber): () => void;
  stream(runId: string, signal?: AbortSignal, lastEventId?: string): ReadableStream<Uint8Array>;
}

/** The logs live with the other state, in the state folder, not in the folder the server was started from. */
function storeRoot(): string {
  if (process.env.CODE_SPACE_EVENT_STORE_DIR) return process.env.CODE_SPACE_EVENT_STORE_DIR;
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_events');
}

/** Where logs were written before they moved to the state folder. */
const legacyRoot = (): string => path.join(process.cwd(), '.codoptic-cache', 'events');

/**
 * Moves the logs from the old folder into the new one. A log already in the new folder is never overwritten, and a log that
 * cannot be moved stays where it was. Returns how many moved.
 */
export async function moveLegacyEventLogs(from: string = legacyRoot(), to: string = storeRoot()): Promise<number> {
  if (path.resolve(from) === path.resolve(to)) return 0;
  const names = (await fs.readdir(from).catch(() => [] as string[])).filter((name) => name.endsWith('.jsonl'));
  if (!names.length) return 0;
  await fs.mkdir(to, { recursive: true });
  let moved = 0;
  for (const name of names) {
    const source = path.join(from, name);
    const target = path.join(to, name);
    if (await fs.stat(target).then(() => true, () => false)) continue;
    try {
      await fs.rename(source, target);
      moved += 1;
    } catch {
      // Another disk: copy it exclusively, check the size, and only then remove the old one.
      try {
        await fs.copyFile(source, target, fsConstants.COPYFILE_EXCL);
        if ((await fs.stat(source)).size === (await fs.stat(target)).size) {
          await fs.rm(source);
          moved += 1;
        }
      } catch {
        // Left where it was; the next start tries again.
      }
    }
  }
  return moved;
}

/** The first event of a log file, read from its head only. Null when there is none it can read. */
async function firstEvent(filePath: string): Promise<StoredAgentEvent | null> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(filePath, 'r');
    const buffer = Buffer.alloc(256 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const line = buffer.subarray(0, bytesRead).toString('utf8').split('\n')[0];
    return line ? (JSON.parse(line) as StoredAgentEvent) : null;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

function redactSecrets(value: unknown, keyHint = ''): unknown {
  if (typeof value === 'string') {
    if (SECRET_KEY_PATTERN.test(keyHint)) return '[REDACTED]';
    // Only the key itself is hidden. The whole text used to go, so a plan that quoted one reached the phone as "[REDACTED]",
    // and "task-management-system" counted as a key (QA2, tester 2).
    return redactSecretText(value);
  }
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, keyHint));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        // Numbers and booleans cannot carry a secret; keep token counts such as inputTokens visible.
        SECRET_KEY_PATTERN.test(key) && (typeof item === 'string' || (item !== null && typeof item === 'object')) ? '[REDACTED]' : redactSecrets(item, key),
      ]),
    );
  }
  return value;
}

/** Whether an event would be stored exactly as it is, with nothing hidden. */
export const storesUnchanged = (value: unknown): boolean => JSON.stringify(redactSecrets(value)) === JSON.stringify(value);

async function endsWithTornLine(filePath: string): Promise<boolean> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(filePath, 'r');
    const { size } = await handle.stat();
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  } finally {
    await handle?.close();
  }
}

async function readJsonl(filePath: string): Promise<StoredAgentEvent[]> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    // A crash mid-append leaves a truncated last line. Skipping it keeps the run readable; one bad line used
    // to make the whole history, and every stream on it, fail (audit CL-6).
    const events: StoredAgentEvent[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;
      try {
        events.push(JSON.parse(line) as StoredAgentEvent);
      } catch {
        /* a truncated or corrupt line is skipped */
      }
    }
    return events.sort((a, b) => a.sequence - b.sequence || a.createdAt - b.createdAt);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

const TAIL_CHUNK_BYTES = 64 * 1024;
const TAIL_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The highest sequence in a run's file, read from the end: appending one event to a long run used to read and parse the whole
 * file when the run's counter was not in memory (QA M10). The tail grows only when one line is bigger than the chunk, up to a
 * limit, past which the whole file is read as before. A torn last line is skipped. 0 for a missing or empty file.
 */
export async function lastSequenceInFile(filePath: string): Promise<number> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(filePath, 'r');
    const { size } = await handle.stat();
    if (size === 0) return 0;
    for (let span = TAIL_CHUNK_BYTES; ; span *= 4) {
      const length = Math.min(size, span);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      const lines = buffer.toString('utf8').split(/\r?\n/);
      // Unless the read reached the start of the file, the first piece may be the end of a line cut off at the chunk's edge.
      if (length < size) lines.shift();
      let highest = 0;
      for (const text of lines) {
        if (!text) continue;
        try {
          const sequence = (JSON.parse(text) as { sequence?: unknown }).sequence;
          if (typeof sequence === 'number' && sequence > highest) highest = sequence;
        } catch {
          /* a torn or corrupt line is skipped */
        }
      }
      if (highest > 0 || length >= size) return highest;
      if (span >= TAIL_MAX_BYTES) return (await readJsonl(filePath)).at(-1)?.sequence ?? 0;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  } finally {
    await handle?.close();
  }
}

/**
 * The sequence number a client says it has seen. Anything that is not a whole, safe, non-negative number replays the whole
 * history: `Number('abc')` is NaN and `sequence > NaN` is never true, so a bad header used to skip everything the client missed.
 */
export function parseLastEventId(value: string | undefined | null): number {
  if (!value || !/^\d{1,15}$/.test(value.trim())) return 0;
  const number = Number(value.trim());
  return Number.isSafeInteger(number) ? number : 0;
}

/** Runs whose last sequence number is kept in memory. */
const SEQUENCE_CACHE_RUNS = 256;

/** The active file is sealed into a segment once it reaches this size, so a reconnect or a list never reads an unbounded file (QA pass 1 M10). */
const DEFAULT_SEGMENT_BYTES = 32 * 1024 * 1024;

function segmentBytesFromEnv(): number {
  const value = Number(process.env.CODE_SPACE_EVENT_SEGMENT_BYTES);
  return Number.isFinite(value) && value >= 1024 ? Math.floor(value) : DEFAULT_SEGMENT_BYTES;
}

export class JsonlEventStore implements EventStore {
  private readonly subscribers = new Map<string, Set<EventSubscriber>>();
  /** Last sequence per run, least recently used first. Bounded: a run evicted from here is read back from its file. */
  private readonly sequences = new Map<string, { sequence: number; size: number }>();
  private readonly queues = new Map<string, Promise<unknown>>();

  private readonly segmentBytes: number;
  private moved?: Promise<number>;

  constructor(
    private readonly root = storeRoot(),
    options: { segmentBytes?: number } = {},
  ) {
    this.segmentBytes = options.segmentBytes ?? segmentBytesFromEnv();
  }

  /** The logs of the old folder are moved once, before this store reads or writes the new one. */
  private settled(): Promise<number> {
    this.moved ??= this.root === storeRoot() ? moveLegacyEventLogs(legacyRoot(), this.root).catch(() => 0) : Promise.resolve(0);
    return this.moved;
  }

  /**
   * Deletes the logs of the given conversations (every run of each). A log whose first event names another conversation, or none,
   * stays. Returns how many logs were deleted.
   */
  async removeLogsOf(sessionIds: readonly string[]): Promise<number> {
    const gone = new Set(sessionIds);
    if (!gone.size) return 0;
    await this.settled();
    const names = (await fs.readdir(this.root).catch(() => [] as string[])).filter((name) => name.endsWith('.jsonl'));
    let removed = 0;
    for (const name of names) {
      const file = path.join(this.root, name);
      const head = await firstEvent(file);
      if (!head?.sessionId || !gone.has(head.sessionId)) continue;
      await withFileLock(file, () => fs.rm(file, { force: true }));
      this.sequences.delete(head.runId ?? '');
      removed += 1;
    }
    return removed;
  }

  /** How many runs the sequence cache holds right now. Used by tests to check the bound. */
  sequenceCacheSize(): number {
    return this.sequences.size;
  }

  /**
   * Appends for one run are serialised: two concurrent appends on a cold cache both read the same last
   * sequence and wrote the same number (audit CL-7). Different runs still append in parallel.
   */
  append<TPayload>(event: AgentEvent<TPayload>): Promise<StoredAgentEvent<TPayload>> {
    const runId = event.runId ?? 'global';
    const previous = this.queues.get(runId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.appendLocked(runId, event));
    const tail = next.catch(() => undefined);
    this.queues.set(runId, tail);
    void tail.then(() => {
      if (this.queues.get(runId) === tail) this.queues.delete(runId);
    });
    return next;
  }

  private async appendLocked<TPayload>(runId: string, event: AgentEvent<TPayload>): Promise<StoredAgentEvent<TPayload>> {
    await this.settled();
    await fs.mkdir(this.root, { recursive: true });
    const file = this.fileForRun(runId);
    // The lock orders this append against another process (or store) writing the same run file. Inside it, the cached
    // sequence is trusted only if the file is the size this store left it: any other size means someone else appended, so
    // the last number is read from the file again (QA2 F3).
    return withFileLock(file, async () => {
      const cached = this.sequences.get(runId);
      let size = await fs.stat(file).then((info) => info.size, () => 0);
      // An empty or missing active file after a rotation (or a restart) carries on from the last sealed segment.
      const current = cached && cached.size === size ? cached.sequence : (await lastSequenceInFile(file)) || (await this.lastSealedSequence(runId));
      if (size >= this.segmentBytes && current > 0) {
        // Seal the active file under the last sequence it holds; this event starts the next one. The rename is atomic, and the
        // lock keeps another writer of this run out meanwhile.
        await fs.rename(file, this.segmentFile(runId, current));
        size = 0;
      }
      const stored: StoredAgentEvent<TPayload> = {
        ...event,
        payload: redactSecrets(event.payload) as TPayload,
        sequence: current + 1,
      };
      // A crash mid-append leaves a line with no end. Starting this event on a new line keeps it readable (audit F4).
      const prefix = (await endsWithTornLine(file)) ? '\n' : '';
      const line = `${prefix}${JSON.stringify(stored)}\n`;
      await fs.appendFile(file, line, 'utf8');
      // The counter moves only once the line is written, so a failed write leaves no gap (QA L6). Re-insert so the most recently
      // used run is last, then drop the least recently used beyond the bound (audit F22).
      this.sequences.delete(runId);
      this.sequences.set(runId, { sequence: stored.sequence, size: size + Buffer.byteLength(line, 'utf8') });
      while (this.sequences.size > SEQUENCE_CACHE_RUNS) {
        const oldest = this.sequences.keys().next().value;
        if (oldest === undefined) break;
        this.sequences.delete(oldest);
      }
      for (const subscriber of this.subscribers.get(runId) ?? []) subscriber(stored);
      return stored;
    });
  }

  emit<TPayload>(input: {
    type: AgentEventType;
    projectId?: string;
    sessionId?: string;
    runId?: string;
    payload: TPayload;
  }): Promise<StoredAgentEvent<TPayload>> {
    return this.append(createAgentEvent(input));
  }

  async list(runId: string, after = 0): Promise<StoredAgentEvent[]> {
    await this.settled();
    const sealed = await this.sealedSegments(runId);
    // A sealed segment named for its last sequence holds nothing newer than that, so one at or below `after` is skipped unread.
    const needed = sealed.filter((segment) => segment.last > after);
    const events: StoredAgentEvent[] = [];
    for (const segment of needed) events.push(...(await readJsonl(segment.file)));
    events.push(...(await readJsonl(this.fileForRun(runId))));
    return after > 0 ? events.filter((event) => event.sequence > after) : events;
  }

  /** The sealed segments of a run, oldest first. Named `<run>.seg-<last sequence>.jsonl`. */
  private async sealedSegments(runId: string): Promise<Array<{ last: number; file: string }>> {
    const prefix = `${encodeURIComponent(runId)}.seg-`;
    const names = await fs.readdir(this.root).catch(() => [] as string[]);
    return names
      .filter((name) => name.startsWith(prefix) && name.endsWith('.jsonl'))
      .map((name) => ({ last: Number(name.slice(prefix.length, -'.jsonl'.length)), file: path.join(this.root, name) }))
      .filter((segment) => Number.isSafeInteger(segment.last) && segment.last > 0)
      .sort((a, b) => a.last - b.last);
  }

  private async lastSealedSequence(runId: string): Promise<number> {
    return (await this.sealedSegments(runId)).at(-1)?.last ?? 0;
  }

  private segmentFile(runId: string, last: number): string {
    return path.join(this.root, `${encodeURIComponent(runId)}.seg-${last}.jsonl`);
  }

  subscribe(runId: string, subscriber: EventSubscriber): () => void {
    const subscribers = this.subscribers.get(runId) ?? new Set<EventSubscriber>();
    subscribers.add(subscriber);
    this.subscribers.set(runId, subscribers);
    return () => {
      subscribers.delete(subscriber);
      if (subscribers.size === 0) this.subscribers.delete(runId);
    };
  }

  stream(runId: string, signal?: AbortSignal, lastEventId?: string): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    return new ReadableStream({
      start: async (controller) => {
        let closed = false;
        const timer: { keepAlive?: ReturnType<typeof setInterval> } = {};
        let unsubscribe = () => {};
        // Subscribers run inside append(): a closed client stream must never make an append throw.
        const send = (event: StoredAgentEvent) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(encodeSseEvent(event, String(event.sequence))));
          } catch {
            closed = true;
            clearInterval(timer.keepAlive);
            unsubscribe();
          }
        };
        const lastSequence = parseLastEventId(lastEventId);
        // Subscribe before reading history, and hold live events until the history is sent. An event
        // appended while the history loads used to fall between the two and never reach the client (CL-4).
        const waiting: StoredAgentEvent[] = [];
        let loading = true;
        unsubscribe = this.subscribe(runId, (event) => {
          if (loading) waiting.push(event);
          else send(event);
        });
        let highest = lastSequence;
        for (const event of await this.list(runId, lastSequence)) {
          if (event.sequence > lastSequence) {
            send(event);
            highest = Math.max(highest, event.sequence);
          }
        }
        loading = false;
        for (const event of waiting) if (event.sequence > highest) send(event);
        if (closed) return;
        timer.keepAlive = setInterval(() => {
          if (closed) return clearInterval(timer.keepAlive);
          try {
            controller.enqueue(encoder.encode(SSE_KEEPALIVE_FRAME));
          } catch {
            closed = true;
            clearInterval(timer.keepAlive);
            unsubscribe();
          }
        }, SSE_KEEPALIVE_MS);
        const close = () => {
          clearInterval(timer.keepAlive);
          unsubscribe();
          if (closed) return;
          closed = true;
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        signal?.addEventListener('abort', close, { once: true });
      },
    });
  }

  private fileForRun(runId: string): string {
    return path.join(this.root, `${encodeURIComponent(runId)}.jsonl`);
  }

  /**
   * Ends the log of every run whose last event is not a terminal one and that has not been written since `startedBefore` (the start of this
   * process): its worker died with the previous process (QA pass 3 X10). Covers runs no record lists as well, since it reads the logs, not the
   * run registry. `isFinished` lets the caller keep a run it knows ended (a Stop whose last event was not written yet). Returns how many
   * logs it ended. Reads only the tail of each file.
   */
  async endUnfinishedRuns(options: { startedBefore: number; message: string; isFinished?: (runId: string) => boolean; limit?: number }): Promise<number> {
    const names = await fs.readdir(this.root).catch(() => [] as string[]);
    const candidates: Array<{ name: string; mtime: number }> = [];
    for (const name of names) {
      if (!name.endsWith('.jsonl') || name.includes('.seg-')) continue;
      const info = await fs.stat(path.join(this.root, name)).catch(() => null);
      if (info?.isFile() && info.size > 0 && info.mtimeMs < options.startedBefore) candidates.push({ name, mtime: info.mtimeMs });
    }
    candidates.sort((a, b) => b.mtime - a.mtime);
    let ended = 0;
    for (const { name } of candidates.slice(0, options.limit ?? 5_000)) {
      const last = await lastEventInFile(path.join(this.root, name));
      if (!last || TERMINAL_EVENT_TYPES.has(last.type) || !last.runId) continue;
      if (options.isFinished?.(last.runId)) continue;
      await this.emit({ type: 'run.failed', runId: last.runId, projectId: last.projectId, sessionId: last.sessionId, payload: { message: options.message } });
      ended += 1;
    }
    return ended;
  }
}

const TERMINAL_EVENT_TYPES = new Set<string>(['run.completed', 'run.failed', 'run.cancelled', 'run.paused']);

/** The last parsable event of a run file, read from the end. null when the file holds none. */
async function lastEventInFile(filePath: string): Promise<StoredAgentEvent | null> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(filePath, 'r');
    const { size } = await handle.stat();
    for (let span = TAIL_CHUNK_BYTES; ; span *= 4) {
      const length = Math.min(size, span);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      const lines = buffer.toString('utf8').split(/\r?\n/);
      if (length < size) lines.shift();
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const text = lines[index];
        if (!text) continue;
        try {
          const event = JSON.parse(text) as StoredAgentEvent;
          if (event && typeof event.type === 'string') return event;
        } catch {
          /* a torn or corrupt line is skipped */
        }
      }
      if (length >= size) return null;
      if (span >= TAIL_MAX_BYTES) return (await readJsonl(filePath)).at(-1) ?? null;
    }
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

const globalStore = globalThis as typeof globalThis & { __codeSpaceEventStore?: JsonlEventStore };

export function getEventStore(): JsonlEventStore {
  globalStore.__codeSpaceEventStore ??= new JsonlEventStore();
  return globalStore.__codeSpaceEventStore;
}

export function redactEventPayloadForTest(value: unknown): unknown {
  return redactSecrets(value);
}

