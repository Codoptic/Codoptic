/**
 * Runs one script under the Mac sandbox, in its own process group, so that Stop, the time limit and the memory limit stop
 * everything it started. Output is kept only up to a cap. The memory limit is a watchdog on the resident size, because macOS
 * does not enforce a virtual memory limit (ulimit -v is refused there).
 */
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildScriptProfile, interpreterPrefixOf } from './profile';

const execFileAsync = promisify(execFile);

export const DEFAULT_SECONDS = 60;
export const MAX_SECONDS = 600;
/** Resident memory a script may use before it is stopped. */
export const MEMORY_BYTES = 1024 * 1024 * 1024;
const OUTPUT_CAP = 64 * 1024;
const WATCH_MS = 500;
/** The one path the child sees. Nothing of the person's environment (keys, tokens) is passed on. */
const SAFE_PATH = '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin';

export interface Interpreter {
  command: string;
  args: string[];
  /** Extra environment for this interpreter only, such as where its installed packages are. */
  env?: Record<string, string>;
}

export interface RunInput {
  interpreter: Interpreter;
  /** Tic's folder: the working folder of the script. */
  folder: string;
  /** The saved script file (inside the folder). */
  file: string;
  home?: string;
  /** The installed packages, which the script may read and never change. */
  packages?: string;
  seconds: number;
  memoryBytes?: number;
  signal?: AbortSignal;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  stopped: boolean;
  overMemory: boolean;
  outputCut: boolean;
}

/** The name of the interpreter this Mac has for a language, or undefined when none is found. */
export function interpreterFor(language: 'python' | 'javascript', exists: (file: string) => boolean): Interpreter | undefined {
  if (language === 'javascript') return { command: process.execPath, args: ['--max-old-space-size=768'] };
  // Not /usr/bin/python3: without Apple's command line tools it is a stub that opens an install window.
  const found = ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/Library/Developer/CommandLineTools/usr/bin/python3'].find(exists);
  return found ? { command: found, args: ['-I', '-B'] } : undefined;
}

/** The sandboxed command line: sandbox-exec with the profile, then the interpreter and the script. */
export function sandboxedCommand(interpreter: Interpreter, profile: string, file: string): { command: string; args: string[] } {
  return { command: 'sandbox-exec', args: ['-p', profile, interpreter.command, ...interpreter.args, file] };
}

/** Keeps the last `max` characters of a stream, so a long output still shows its end. */
function keep(current: string, chunk: string, max: number): { text: string; cut: boolean } {
  const next = current + chunk;
  return next.length > max ? { text: next.slice(0, max), cut: true } : { text: next, cut: false };
}

/** Resident memory of everything in a process group in bytes, or undefined when it has already ended. */
async function residentBytes(group: number): Promise<number | undefined> {
  try {
    const { stdout } = await execFileAsync('ps', ['-axo', 'pgid=,rss=']);
    const kb = stdout.split('\n').map((line) => line.trim().split(/\s+/u).map(Number)).reduce((sum, [pgid, rss]) => (pgid === group ? sum + (rss ?? 0) : sum), 0);
    return Number.isFinite(kb) && kb > 0 ? kb * 1024 : undefined;
  } catch {
    return undefined;
  }
}

/** Runs the script. Resolves when it ends for any reason; never rejects for what the script did. */
export async function runSandboxed(input: RunInput): Promise<RunResult> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'tic-run-'));
  try {
    const profile = buildScriptProfile({ folder: input.folder, tmp, interpreterPrefix: interpreterPrefixOf(input.interpreter.command, input.home ?? os.homedir()), packages: input.packages });
    const { command, args } = sandboxedCommand(input.interpreter, profile, input.file);
    const env: Record<string, string> = { PATH: SAFE_PATH, HOME: tmp, TMPDIR: tmp, LANG: 'en_AU.UTF-8', PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', ...(input.interpreter.env ?? {}) };
    return await new Promise<RunResult>((resolve) => {
      const child = spawn(command, args, { cwd: input.folder, env: env as NodeJS.ProcessEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let cut = false;
      let timedOut = false;
      let stopped = false;
      let overMemory = false;
      let done = false;
      const killGroup = () => {
        if (child.pid === undefined) return;
        try {
          // Only the group this run started: the child was spawned detached, so its number is its group.
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      };
      const timer = setTimeout(() => { timedOut = true; killGroup(); }, input.seconds * 1000);
      const limit = input.memoryBytes ?? MEMORY_BYTES;
      const watch = setInterval(() => {
        if (child.pid === undefined) return;
        void residentBytes(child.pid).then((bytes) => {
          if (bytes !== undefined && bytes > limit && !done) { overMemory = true; killGroup(); }
        });
      }, WATCH_MS);
      const onAbort = () => { stopped = true; killGroup(); };
      if (input.signal?.aborted) onAbort();
      input.signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => { const kept = keep(stdout, chunk, OUTPUT_CAP); stdout = kept.text; cut ||= kept.cut; });
      child.stderr.on('data', (chunk: string) => { const kept = keep(stderr, chunk, OUTPUT_CAP); stderr = kept.text; cut ||= kept.cut; });
      const finish = (code: number | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(watch);
        input.signal?.removeEventListener('abort', onAbort);
        // Anything the script left running in its group is stopped too.
        killGroup();
        resolve({ code, stdout, stderr, timedOut, stopped, overMemory, outputCut: cut });
      };
      child.on('error', () => finish(null));
      child.on('close', (code) => finish(code));
    });
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}
