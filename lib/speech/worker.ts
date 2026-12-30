import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { keepSpeech, type SpeechSegment } from './speechSegments';

export type LocalSpeechCode = 'not-set-up' | 'no-ffmpeg' | 'bad-audio' | 'model' | 'failed' | 'timeout';

/** A speech failure on this Mac. The message is written for the person and shown as it is. */
export class LocalSpeechError extends Error {
  readonly status = 503;
  constructor(readonly code: LocalSpeechCode, message: string) {
    super(message);
    this.name = 'LocalSpeechError';
  }
}

export interface WorkerLaunch {
  command: string;
  args: string[];
}

/** Starts the worker process. Injected, so tests can use a fake one. */
export type Launch = (launch: WorkerLaunch) => ChildProcess;

/** Transcribing never downloads a model: only Set up, which the person starts, may. */
export const spawnWorker: Launch = (launch) => spawn(launch.command, launch.args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, HF_HUB_OFFLINE: '1' } });

export const NOT_SET_UP = 'Speech on this Mac is not set up yet. Open Settings, choose Speech, then choose Set up.';
const READY_MS = 240_000;
const REPLY_MS = 180_000;

interface Reply {
  id?: number;
  event?: string;
  ok?: boolean;
  text?: string;
  /** Each piece of the text with the model's confidence in it. Absent from older helpers: then the text is used as it is. */
  segments?: SpeechSegment[];
  code?: string;
  message?: string;
}

/** Maps a reply code from the worker to an error the person can act on. */
export function fromWorker(code: string | undefined, message: string | undefined): LocalSpeechError {
  const text = message || 'The recording could not be transcribed on this Mac. Try again.';
  if (code === 'missing') return new LocalSpeechError('not-set-up', NOT_SET_UP);
  if (code === 'no-ffmpeg') return new LocalSpeechError('no-ffmpeg', text);
  if (code === 'bad-audio') return new LocalSpeechError('bad-audio', text);
  if (code === 'model') return new LocalSpeechError('model', text);
  return new LocalSpeechError('failed', text);
}

export interface TranscribeRequest {
  command: string;
  args: string[];
  /** Identifies the model and runtime. A different key starts a new process. */
  key: string;
  file: string;
  language?: string | null;
  signal?: AbortSignal;
}

interface Session {
  child: ChildProcess;
  key: string;
  ready: Promise<void>;
  markReady: () => void;
  failReady: (error: Error) => void;
  pending: Map<number, (reply: Reply) => void>;
}

/**
 * One worker process that keeps its model loaded. It starts on the first recording and stops itself after a few
 * idle minutes. Requests go one at a time, because the model handles one recording at a time.
 */
export class SpeechWorker {
  private session: Session | null = null;
  private nextId = 1;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly launch: Launch = spawnWorker) {}

  transcribe(request: TranscribeRequest): Promise<string> {
    const run = this.queue.then(() => this.runOne(request));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async runOne(request: TranscribeRequest): Promise<string> {
    if (request.signal?.aborted) throw new LocalSpeechError('failed', 'The recording was cancelled.');
    const session = this.start(request);
    await this.withTimeout(session.ready, READY_MS, 'The speech model took too long to load. Try again.', request.signal);
    const id = this.nextId++;
    const reply = await new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stop();
        reject(new LocalSpeechError('timeout', 'Speech on this Mac took too long. Try a shorter recording, or try again.'));
      }, REPLY_MS);
      const abort = () => {
        clearTimeout(timer);
        this.stop();
        reject(new LocalSpeechError('failed', 'The recording was cancelled.'));
      };
      request.signal?.addEventListener('abort', abort, { once: true });
      session.pending.set(id, (value) => {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', abort);
        resolve(value);
      });
      session.child.stdin?.write(`${JSON.stringify({ id, op: 'transcribe', path: request.file, language: request.language ?? null })}\n`);
    });
    if (!reply.ok) throw fromWorker(reply.code, reply.message);
    // Pieces the model heard only as noise (a tone, a hum) are dropped here, so they never reach Tic.
    return reply.segments ? keepSpeech(reply.segments) : (reply.text ?? '');
  }

  /** Waits for the model to load, or fails after `ms` or when the recording is cancelled. */
  private withTimeout(promise: Promise<void>, ms: number, message: string, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stop();
        reject(new LocalSpeechError('timeout', message));
      }, ms);
      const abort = () => {
        clearTimeout(timer);
        this.stop();
        reject(new LocalSpeechError('failed', 'The recording was cancelled.'));
      };
      signal?.addEventListener('abort', abort, { once: true });
      promise.then(
        () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          resolve();
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  /** The running process for this key, or a new one. Its ready promise settles when the model is loaded. */
  private start(request: TranscribeRequest): Session {
    if (this.session && this.session.key === request.key) return this.session;
    this.stop();
    let child: ChildProcess;
    try {
      child = this.launch({ command: request.command, args: request.args });
    } catch {
      throw new LocalSpeechError('not-set-up', NOT_SET_UP);
    }
    let markReady!: () => void;
    let failReady!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      markReady = resolve;
      failReady = reject;
    });
    ready.catch(() => undefined);
    const session: Session = { child, key: request.key, ready, markReady, failReady, pending: new Map() };
    this.session = session;
    const lines = createInterface({ input: child.stdout! });
    lines.on('line', (line) => this.onLine(session, line));
    child.stderr?.resume();
    child.on('error', () => this.fail(session, new LocalSpeechError('not-set-up', NOT_SET_UP)));
    child.on('exit', () => this.fail(session, new LocalSpeechError('failed', 'The speech runtime stopped. Try again.')));
    return session;
  }

  /** Ends this process's session: the model never loaded, or it stopped with requests waiting. */
  private fail(session: Session, error: LocalSpeechError): void {
    if (this.session !== session) return;
    this.session = null;
    session.failReady(error);
    for (const waiter of session.pending.values()) waiter({ ok: false, code: error.code, message: error.message });
    session.pending.clear();
  }

  private onLine(session: Session, line: string): void {
    if (this.session !== session) return;
    let message: Reply & { event?: string; code?: string };
    try {
      message = JSON.parse(line) as Reply;
    } catch {
      return;
    }
    if (message.event === 'ready') return session.markReady();
    if (message.event === 'error') return this.fail(session, fromWorker(message.code, message.message));
    if (message.event === 'idle-stop') {
      this.session = null;
      return;
    }
    if (typeof message.id === 'number') {
      const waiter = session.pending.get(message.id);
      session.pending.delete(message.id);
      waiter?.(message);
    }
  }

  /** Stops the process now. The next recording starts it again. */
  stop(): void {
    const session = this.session;
    this.session = null;
    session?.child.kill();
  }
}
