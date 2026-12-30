/**
 * The local picture runner: a small program on this Mac's loopback address that makes Z-Image Turbo pictures with mflux.
 * It starts when a picture is asked for, one runs at a time, Stop really stops it, and it stops by itself after idle minutes
 * counted from the end of the last picture; it never stops while a picture is being made.
 * The person never types an address: the address is this supervisor's own choice, on 127.0.0.1 and a free port.
 * Each run gets a random token that every request must send, and the child exits when its stdin pipe closes, so a Codoptic
 * that stops or crashes does not leave the model in memory.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { spawn as nodeSpawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import { childEnv } from './childEnv';

export interface RunnerChild {
  kill(signal?: NodeJS.Signals): boolean;
  /** 'error' means the program could not be started at all (for example its Python is missing); 'exit' means it ended. */
  on(event: 'exit', cb: (code: number | null) => void): void;
  on(event: 'error', cb: (error: Error) => void): void;
}

export interface RunnerDeps {
  /** The venv's python, with mflux installed by the set up. */
  python: string;
  /** The runner script shipped with Codoptic. */
  script: string;
  idleMinutes: number;
  now(): number;
  freePort(): Promise<number>;
  /** The model folder the set up fetched; null when no set up has finished. */
  modelPath(): string | null;
  /** A new secret for one run of the program. */
  newToken(): string;
  /** Starts the program with stdin as a pipe. `extra` is added to an allow-listed environment; nothing else is passed. */
  spawn(command: string, args: string[], extra: Record<string, string>): RunnerChild;
  /** True when the process answers on its health route with the token. */
  health(url: string, token: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  /** Calls fn every minute; returns a cancel. */
  schedule(fn: () => void, ms: number): () => void;
}

export interface RunnerStatus { state: 'stopped' | 'starting' | 'running' | 'stopping'; url: string | null }

/** A picture in progress holds the program: it is not stopped for idleness until the lease is done. */
export interface Lease { url: string; token: string; done(): void }

const START_TRIES = 120;
const STOP_WAIT_MS = 5_000;
export const MISSING_PROGRAM = 'The picture program is missing. Set it up again in Settings.';

export class LocalRunner {
  private child: RunnerChild | null = null;
  private url: string | null = null;
  private token: string | null = null;
  private state: RunnerStatus['state'] = 'stopped';
  private lastUsed = 0;
  private busy = 0;
  private cancelIdle: (() => void) | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** A stop that is running: a new ask waits for it, so it never gets the address of a program that is ending. */
  private stopping: Promise<void> | null = null;
  /** A start that is running: a second ask shares it, so it never gets an address before the program answers. */
  private starting: Promise<{ url: string; token: string }> | null = null;
  /** Asks made and not yet answered. An idle check does not stop the program while any is waiting. */
  private asks = 0;

  constructor(private readonly deps: RunnerDeps) {}

  status(): RunnerStatus {
    return { state: this.state, url: this.url };
  }

  /** Starts the program if needed and holds it until done() is called. One ask at a time. */
  acquire(): Promise<Lease> {
    this.asks += 1;
    const next = this.queue.then(() => this.startNow());
    this.queue = next.catch(() => undefined);
    return next.then(({ url, token }) => {
      this.asks -= 1;
      this.busy += 1;
      let finished = false;
      return {
        url,
        token,
        done: () => {
          if (finished) return;
          finished = true;
          this.busy -= 1;
          this.lastUsed = this.deps.now();
        },
      };
    }, (error: unknown) => {
      this.asks -= 1;
      throw error;
    });
  }

  /** The address of the running program, for a caller that makes no picture itself. */
  async ensure(): Promise<string> {
    const lease = await this.acquire();
    lease.done();
    return lease.url;
  }

  private startNow(): Promise<{ url: string; token: string }> {
    this.lastUsed = this.deps.now();
    if (this.stopping) return this.stopping.then(() => this.startNow());
    if (this.starting) return this.starting;
    if (this.child && this.url && this.token && this.state === 'running') return Promise.resolve({ url: this.url, token: this.token });
    this.starting = this.launch().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async launch(): Promise<{ url: string; token: string }> {
    const modelPath = this.deps.modelPath();
    if (!modelPath) throw new Error('The picture model is not set up yet. Set it up under Pictures in Settings.');
    this.state = 'starting';
    const port = await this.deps.freePort();
    const url = `http://127.0.0.1:${port}`;
    const token = this.deps.newToken();
    const child = this.deps.spawn(
      this.deps.python,
      [this.deps.script, '--host', '127.0.0.1', '--port', String(port), '--model-path', modelPath],
      { HF_HUB_OFFLINE: '1', CODOPTIC_RUNNER_TOKEN: token },
    );
    this.child = child;
    this.url = url;
    this.token = token;
    let couldNotStart = false;
    child.on('error', () => {
      couldNotStart = true;
      if (this.child === child) this.forget();
    });
    child.on('exit', () => {
      if (this.child === child) this.forget();
    });
    for (let attempt = 0; attempt < START_TRIES; attempt += 1) {
      if (couldNotStart) throw new Error(MISSING_PROGRAM);
      if (this.child !== child) throw new Error('The picture program stopped while it was starting.');
      const healthy = await this.deps.health(url, token);
      if (this.child !== child) throw new Error(couldNotStart ? MISSING_PROGRAM : 'The picture program stopped while it was starting.');
      if (healthy) {
        this.state = 'running';
        this.cancelIdle = this.deps.schedule(() => this.checkIdle(), 60_000);
        return { url, token };
      }
      await this.deps.sleep(1_000);
    }
    await this.stop();
    throw new Error('The picture program did not start. Try again; if it keeps happening, the Mac may be short of memory.');
  }

  private checkIdle(): void {
    if (this.state !== 'running' || this.busy > 0 || this.asks > 0) return;
    if (this.deps.now() - this.lastUsed >= this.deps.idleMinutes * 60_000) void this.stop();
  }

  private forget(): void {
    this.child = null;
    this.url = null;
    this.token = null;
    this.state = 'stopped';
    this.cancelIdle?.();
    this.cancelIdle = null;
  }

  /** Stops the program: a polite stop first, then a forced one. Resolves only once the process has gone. */
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (!this.child) return Promise.resolve();
    this.stopping = this.stopNow().finally(() => { this.stopping = null; });
    return this.stopping;
  }

  private async stopNow(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.state = 'stopping';
    let exited = false;
    const gone = new Promise<void>((resolve) => child.on('exit', () => { exited = true; resolve(); }));
    child.kill('SIGTERM');
    await Promise.race([gone, this.deps.sleep(STOP_WAIT_MS)]);
    if (!exited) {
      child.kill('SIGKILL');
      // A process that never reports its exit must not hold Stop forever: the app forgets it and says so.
      await Promise.race([gone, this.deps.sleep(STOP_WAIT_MS)]);
    }
    this.forget();
  }
}

/** The one supervisor the app uses, for this Mac's own venv, script and set-up model folder. */
export function defaultRunnerDeps(python: string, script: string, modelPath: () => string | null): RunnerDeps {
  return {
    python,
    script,
    idleMinutes: 10,
    now: () => Date.now(),
    modelPath,
    newToken: () => randomBytes(32).toString('hex'),
    freePort: () =>
      new Promise((resolve, reject) => {
        const server = createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
          const address = server.address();
          const port = typeof address === 'object' && address ? address.port : 0;
          server.close(() => resolve(port));
        });
      }),
    spawn: (command, args, extra) => {
      const child = nodeSpawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'], detached: false, env: childEnv(extra) });
      return {
        kill: (signal) => child.kill(signal),
        on: (event: 'exit' | 'error', cb: (arg: never) => void) => {
          child.on(event, (arg: number | null | Error) => (cb as (value: unknown) => void)(arg));
        },
      };
    },
    health: async (url, token) => {
      try {
        const res = await fetch(`${url}/health`, { headers: { 'x-codoptic-token': token }, signal: AbortSignal.timeout(1_500) });
        return res.ok;
      } catch {
        return false;
      }
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    schedule: (fn, ms) => {
      const timer = setInterval(fn, ms);
      return () => clearInterval(timer);
    },
  };
}

/**
 * Finds zimageRunner.py whether Codoptic runs from the project folder or from a built copy started elsewhere: the
 * CODOPTIC_ZIMAGE_RUNNER variable wins, then the folders above the current folder and the start script, as lib/speech does.
 */
export function runnerScriptPath(opts: { env?: Record<string, string | undefined>; cwd?: string; entry?: string } = {}): string {
  const env = opts.env ?? process.env;
  if (env.CODOPTIC_ZIMAGE_RUNNER && existsSync(env.CODOPTIC_ZIMAGE_RUNNER)) return env.CODOPTIC_ZIMAGE_RUNNER;
  const rel = path.join('lib', 'media', 'zimageRunner.py');
  const cwd = opts.cwd ?? process.cwd();
  const entry = opts.entry ?? process.argv[1] ?? cwd;
  for (const start of [cwd, path.dirname(entry)]) {
    let here = path.resolve(start);
    for (;;) {
      const candidate = path.join(here, rel);
      if (existsSync(candidate)) return candidate;
      const up = path.dirname(here);
      if (up === here) break;
      here = up;
    }
  }
  return path.join(cwd, rel);
}
