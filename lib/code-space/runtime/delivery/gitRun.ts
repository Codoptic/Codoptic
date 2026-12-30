import { spawn } from 'node:child_process';
import { hardenGitArgs, HARDENED_GIT_ENV } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';

/**
 * Runs git without blocking the server. Every call is asynchronous, never waits for a password (GIT_TERMINAL_PROMPT=0), and
 * is stopped on its timeout together with everything it started (its own process group). Reading takes 60 seconds at most,
 * fetching and pushing 180.
 */
export const READ_TIMEOUT_MS = 60_000;
export const WRITE_TIMEOUT_MS = 180_000;

export interface GitRun {
  status: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** A plain reason when git did not run to the end. */
  error?: string;
}

export function runGit(cwd: string, args: string[], options: { timeoutMs: number; env?: Record<string, string>; input?: string }): Promise<GitRun> {
  return new Promise((resolve) => {
    const child = spawn('git', hardenGitArgs(['-C', cwd, ...args]), {
      env: scrubbedChildEnv(process.env, { ...HARDENED_GIT_ENV, GIT_TERMINAL_PROMPT: '0', ...(options.env ?? {}) }),
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (result: GitRun) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const stopGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => {
      stopGroup();
      finish({ status: null, stdout, stderr, timedOut: true, error: `git ${args[0] ?? ''} did not finish in ${options.timeoutMs / 1000} seconds, so it was stopped.` });
    }, options.timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', (error) => finish({ status: null, stdout, stderr, timedOut: false, error: `git could not be run: ${error.message}` }));
    child.on('close', (status) => finish({ status, stdout, stderr, timedOut: false }));
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input ?? '');
  });
}
