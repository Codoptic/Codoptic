/**
 * The local picture runner: a small program on this Mac's loopback address that makes Z-Image Turbo pictures with mflux.
 * It is started when a picture is asked for, only one runs at a time, Stop really stops it, and it stops by itself after idle minutes.
 * The person never types an address: the address is this supervisor's own choice, on 127.0.0.1 and a free port.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';

export interface RunnerChild {
  kill(signal?: NodeJS.Signals): boolean;
  on(event: 'exit', cb: (code: number | null) => void): void;
}

export interface RunnerDeps {
  /** The venv's python, with mflux installed by the set up. */
  python: string;
  /** The runner script shipped with Codoptic. */
  script: string;
  idleMinutes: number;
  now(): number;
  freePort(): Promise<number>;
  spawn(command: string, args: string[]): RunnerChild;
  /** True when the process answers on its health route. */
  health(url: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  /** Calls fn every minute; returns a cancel. */
  schedule(fn: () => void, ms: number): () => void;
}

export interface RunnerStatus { state: 'stopped' | 'starting' | 'running' | 'stopping'; url: string | null }

const START_TRIES = 120;
const STOP_WAIT_MS = 5_000;

export class LocalRunner {
  private child: RunnerChild | null = null;
  private url: string | null = null;
  private state: RunnerStatus['state'] = 'stopped';
  private lastUsed = 0;
  private cancelIdle: (() => void) | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: RunnerDeps) {}

  status(): RunnerStatus {
    return { state: this.state, url: this.url };
  }

  /** The address of the running program, starting it first when it is not running. One ask at a time. */
  ensure(): Promise<string> {
    const next = this.queue.then(() => this.ensureNow());
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async ensureNow(): Promise<string> {
    this.lastUsed = this.deps.now();
    if (this.child && this.url) return this.url;
    this.state = 'starting';
    const port = await this.deps.freePort();
    const url = `http://127.0.0.1:${port}`;
    const child = this.deps.spawn(this.deps.python, [this.deps.script, '--host', '127.0.0.1', '--port', String(port)]);
    this.child = child;
    this.url = url;
    child.on('exit', () => {
      if (this.child === child) this.forget();
    });
    for (let attempt = 0; attempt < START_TRIES; attempt += 1) {
      if (this.child !== child) throw new Error('The picture program stopped while it was starting.');
      if (await this.deps.health(url)) {
        this.state = 'running';
        this.cancelIdle = this.deps.schedule(() => this.checkIdle(), 60_000);
        return url;
      }
      await this.deps.sleep(1_000);
    }
    await this.stop();
    throw new Error('The picture program did not start. Try again; if it keeps happening, the Mac may be short of memory.');
  }

  private checkIdle(): void {
    if (this.state !== 'running') return;
    if (this.deps.now() - this.lastUsed >= this.deps.idleMinutes * 60_000) void this.stop();
  }

  private forget(): void {
    this.child = null;
    this.url = null;
    this.state = 'stopped';
    this.cancelIdle?.();
    this.cancelIdle = null;
  }

  /** Stops the program: a polite stop first, then a forced one. Resolves only once the process has gone. */
  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.state = 'stopping';
    let exited = false;
    const gone = new Promise<void>((resolve) => child.on('exit', () => { exited = true; resolve(); }));
    child.kill('SIGTERM');
    await Promise.race([gone, this.deps.sleep(STOP_WAIT_MS)]);
    if (!exited) {
      child.kill('SIGKILL');
      await gone;
    }
    this.forget();
  }
}

/** The one supervisor the app uses, for this Mac's own venv and script. */
export function defaultRunnerDeps(python: string, script: string): RunnerDeps {
  return {
    python,
    script,
    idleMinutes: 10,
    now: () => Date.now(),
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
    spawn: (command, args) => {
      const child = nodeSpawn(command, args, { stdio: 'ignore', detached: false, env: { ...process.env, PYTHONUNBUFFERED: '1' } });
      return {
        kill: (signal) => child.kill(signal),
        on: (event, cb) => child.on(event, (code: number | null) => cb(code)),
      };
    },
    health: async (url) => {
      try {
        const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1_500) });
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

export const RUNNER_SCRIPT = (): string => path.join(process.cwd(), 'lib', 'media', 'zimageRunner.py');
