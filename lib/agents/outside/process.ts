import { spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { processShared } from '@/lib/processShared';
import { scrubbedChildEnv } from '@/lib/security/secrets';
import { forgetProgram, noteProgram } from './leftovers';

/** Starting, reading and stopping another agent's program. What its lines mean is each adapter's business. */

const LAST_WORDS_MS = 1_000;
const STOP_WAIT_MS = 5_000;
const ERROR_CHARS = 8_000;
/** A line longer than this is not a report: it is dropped, so a program gone wrong cannot fill the memory. */
const LINE_CHARS = 16 * 1024 * 1024;

const running = processShared('outsideAgents.running', () => new Set<AgentProcess>());
let watching = false;

/** The programs still running when Codoptic stops are stopped with it: each is in a group of its own and would live on. */
function stopWithCodoptic(): void {
  if (watching) return;
  watching = true;
  process.once('exit', () => {
    for (const one of running) one.kill('SIGKILL');
  });
}

export interface ProcessInput {
  command: string;
  args: string[];
  cwd: string;
  /** Added to the cleaned environment. Codoptic's own keys never reach another agent. */
  env?: Record<string, string>;
  /** Variables it must not see, by the start of their names. */
  without?: string[];
  /** Each line of JSON it prints. Anything else it prints is ignored. */
  onLine: (value: unknown) => void;
}

export function childEnv({ env, without = [] }: Pick<ProcessInput, 'env' | 'without'> = {}): NodeJS.ProcessEnv {
  const kept = Object.entries(scrubbedChildEnv(process.env)).filter(([name]) => !without.some((start) => name.startsWith(start)));
  return { ...Object.fromEntries(kept), ...env } as NodeJS.ProcessEnv;
}

export class AgentProcess {
  private readonly child: ChildProcess;
  private rest = '';
  private said = '';
  /** Resolves when the program has ended, with its exit code; null when it was stopped or could not start. */
  readonly ended: Promise<number | null>;

  constructor(input: ProcessInput) {
    stopWithCodoptic();
    this.child = spawn(input.command, input.args, { cwd: input.cwd, env: childEnv(input), stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    running.add(this);
    if (this.child.pid) void noteProgram(this.child.pid, () => running.has(this));
    this.child.stdout!.setEncoding('utf8').on('data', (text: string) => this.read(text, input.onLine));
    this.child.stderr!.setEncoding('utf8').on('data', (text: string) => (this.said = `${this.said}${text}`.slice(-ERROR_CHARS)));
    // A program that ended closes its input: the next write fails, and its end says why.
    this.child.stdin!.on('error', () => undefined);
    this.ended = new Promise((resolve) => {
      const done = (code: number | null) => {
        running.delete(this);
        // Once it has ended, whatever it started in its group is ours to end too: with no pipe held, `close` comes at once and the
        // exit timer below would then do nothing, so the group was never swept (audit A3, orphan leak).
        this.sweep();
        if (this.child.pid) forgetProgram(this.child.pid);
        resolve(code);
      };
      this.child.once('error', (error) => {
        this.said = `${this.said}\n${error.message}`.trim();
        done(null);
      });
      const over = (code: number | null) => {
        if (!running.has(this)) return;
        this.read('\n', input.onLine);
        done(code);
      };
      this.child.once('close', over);
      // Something it left running can hold its output open for good, and the turn with it. That goes too.
      this.child.once('exit', (code) => setTimeout(() => {
        if (!running.has(this)) return;
        this.kill('SIGKILL');
        over(code);
      }, LAST_WORDS_MS));
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  /** The end of what it printed as errors. May hold paths; shown to the person only when it failed. */
  get errors(): string {
    return this.said.trim();
  }

  private read(text: string, onLine: (value: unknown) => void): void {
    this.rest += text;
    const lines = this.rest.split('\n');
    this.rest = lines.pop() ?? '';
    if (this.rest.length > LINE_CHARS) this.rest = '';
    for (const line of lines) {
      if (!/^\s*[{[]/.test(line)) continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      onLine(value);
    }
  }

  write(value: unknown): void {
    if (this.child.stdin!.writable) this.child.stdin!.write(`${JSON.stringify(value)}\n`);
  }

  /** Says that no more input comes: a program that reads to the end then finishes. */
  endInput(): void {
    this.child.stdin!.end();
  }

  /** Ends what is still running in the program's own group after it has ended. A group that is already empty is left alone. */
  private sweep(): void {
    if (!this.child.pid || process.platform === 'win32') return;
    try {
      process.kill(-this.child.pid, 0);
    } catch {
      return;
    }
    this.kill('SIGKILL');
  }

  /** The whole group: the commands and servers it started go with it. */
  kill(signal: NodeJS.Signals): void {
    if (!this.child.pid) return;
    try {
      process.kill(-this.child.pid, signal);
    } catch { /* already gone */ }
  }

  async stop(): Promise<void> {
    if (!running.has(this)) return;
    this.kill('SIGTERM');
    const timer = setTimeout(() => this.kill('SIGKILL'), STOP_WAIT_MS);
    await this.ended;
    clearTimeout(timer);
    // Something it started may have outlived it in the same group.
    this.kill('SIGKILL');
  }
}

/** The first of these that is there and can be run: a name is looked for on the PATH and where such programs are usually put. */
export async function findProgram(names: string[]): Promise<string | null> {
  const home = process.env.HOME ?? '';
  const folders = [...(process.env.PATH ?? '').split(':'), `${home}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin', `${home}/bin`].filter(Boolean);
  for (const name of names) {
    for (const file of name.startsWith('/') ? [name] : folders.map((folder) => path.join(folder, name))) {
      if (await fs.access(file, fs.constants.X_OK).then(() => true, () => false)) return file;
    }
  }
  return null;
}

/** Runs a program to its end and returns what it printed. For short questions: its version, whether it is signed in. */
export function askProgram(command: string, args: string[], waitMs = 15_000): Promise<{ code: number | null; out: string; errors: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: scrubbedChildEnv(process.env) as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let errors = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (out = `${out}${text}`.slice(0, 1_000_000)));
    child.stderr.setEncoding('utf8').on('data', (text: string) => (errors = `${errors}${text}`.slice(-ERROR_CHARS)));
    const timer = setTimeout(() => child.kill('SIGKILL'), waitMs);
    const done = (code: number | null) => {
      clearTimeout(timer);
      resolve({ code, out, errors });
    };
    child.once('error', () => done(null));
    child.once('close', done);
  });
}
