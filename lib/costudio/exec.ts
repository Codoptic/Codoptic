/**
 * Runs a program with an argument list, never a shell string. ffmpeg and the others run at a low priority (nice), because the Mac
 * is shared. Paths come from our own store, never from a model.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { findFfmpeg } from '../speech/paths';

export interface RunOptions {
  /** Lower the priority of the child. On by default for media tools. */
  nice?: boolean;
  signal?: AbortSignal;
  /** Stop when no output has come for this many milliseconds. */
  idleMs?: number;
  /** Each chunk of stderr as it comes. */
  onStderr?: (text: string) => void;
  /** Each chunk of stdout as it comes. */
  onStdout?: (text: string) => void;
}

export interface RunResult { code: number | null; stdout: string; stderr: string; idled: boolean }

export class ToolMissingError extends Error {
  constructor(public readonly tool: string) {
    super(`${tool} is not installed. Install it with: brew install ffmpeg`);
    this.name = 'ToolMissingError';
  }
}

export function ffmpegPath(): string {
  const found = findFfmpeg();
  if (!found) throw new ToolMissingError('ffmpeg');
  return found;
}

export function ffprobePath(): string {
  return path.join(path.dirname(ffmpegPath()), 'ffprobe');
}

export function run(bin: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const nice = opts.nice ?? true;
  const command = nice ? '/usr/bin/nice' : bin;
  const argv = nice ? ['-n', '10', bin, ...args] : args;
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let idled = false;
    let timer: NodeJS.Timeout | undefined;
    const arm = () => {
      if (!opts.idleMs) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        idled = true;
        child.kill('SIGTERM');
      }, opts.idleMs);
    };
    arm();
    const onAbort = () => child.kill('SIGTERM');
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d: Buffer) => {
      const text = d.toString();
      stdout += text;
      arm();
      opts.onStdout?.(text);
    });
    child.stderr.on('data', (d: Buffer) => {
      const text = d.toString();
      stderr += text;
      arm();
      opts.onStderr?.(text);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr, idled });
    });
  });
}
