import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isOwnServerUrl } from '@/lib/security/ownServer';
import { detectPackageManager } from '../validationRunner';
import { stripAnsi, type TerminalRunner } from '../terminalRunner';
import { rememberPreview } from '@/lib/code-space/pointing/preview';
import type { TerminalCommand } from '../terminalPolicy';

/** How long a dev server may take to print its address, and how long the whole server may run for one check. */
export const DEV_SERVER_READY_MS = 90_000;
export const DEV_SERVER_LIFETIME_MS = 240_000;

/** The scripts that start a page server, most likely first. */
const DEV_SCRIPTS = ['dev', 'preview', 'start'];

/**
 * The project's command that serves its pages locally, through the package manager the project uses. Null when the project
 * has no such script. The command runs through the same terminal path as any other command, so the usual approval rules apply.
 */
export async function findDevCommand(root: string): Promise<TerminalCommand | null> {
  let pkg: { scripts?: Record<string, string>; packageManager?: string };
  try {
    pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as typeof pkg;
  } catch {
    return null;
  }
  const scripts = pkg.scripts ?? {};
  const script = DEV_SCRIPTS.find((name) => typeof scripts[name] === 'string' && scripts[name]!.trim());
  if (!script) return null;
  const packageManager = await detectPackageManager(root, pkg.packageManager);
  return {
    kind: 'script',
    command: packageManager,
    args: ['run', script],
    cwd: root,
    reason: `Starts the project's "${script}" script so the changed pages can be opened in a browser.`,
    timeoutMs: DEV_SERVER_LIFETIME_MS,
  };
}

/** The first local address a server prints (localhost, 127.0.0.1 or [::1]), as an origin with its port, or null. */
export function findLocalOrigin(output: string): string | null {
  const match = /(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]):(\d{2,5})/.exec(stripAnsi(output));
  if (!match) return null;
  const port = Number(match[3]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `${match[1]}://${match[2]}:${port}`;
}

export type DevServerStart =
  | { ok: true; origin: string; stop: () => Promise<void> }
  | { ok: false; reason: string };

/**
 * Start the project's server through the terminal path and wait for its address. The server is stopped by aborting the
 * command, which signals its whole process group; the command's own timeout is the backstop. Never throws.
 */
export async function startDevServer(input: {
  terminal: TerminalRunner;
  root: string;
  command: TerminalCommand;
  signal?: AbortSignal;
  readyMs?: number;
}): Promise<DevServerStart> {
  const controller = new AbortController();
  const stopOnRunAbort = () => controller.abort();
  input.signal?.addEventListener('abort', stopOnRunAbort, { once: true });
  let output = '';
  let resolveOrigin: (origin: string | null) => void = () => undefined;
  const origin = new Promise<string | null>((resolve) => {
    resolveOrigin = resolve;
  });
  const finished = input.terminal
    .runStreaming(input.command, input.root, (chunk) => {
      output = `${output}${chunk.chunk}`.slice(-20_000);
      const found = findLocalOrigin(output);
      if (found) resolveOrigin(found);
    }, controller.signal)
    .then((result) => {
      resolveOrigin(null);
      return result;
    });

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), input.readyMs ?? DEV_SERVER_READY_MS);
    timer.unref?.();
  });
  const found = await Promise.race([origin, timeout]);
  if (timer) clearTimeout(timer);

  const stop = async () => {
    controller.abort();
    await finished.catch(() => undefined);
    input.signal?.removeEventListener('abort', stopOnRunAbort);
  };
  if (!found) {
    // Abort first: the server is still running, and waiting on it would hold the run until its lifetime limit.
    controller.abort();
    const result = await finished.catch(() => null);
    input.signal?.removeEventListener('abort', stopOnRunAbort);
    return { ok: false, reason: serverFailureReason(result?.output ?? output) };
  }
  if (isOwnServerUrl(found)) {
    await stop();
    return { ok: false, reason: `the server printed ${found}, which is Codoptic's own address, so the agent does not open it` };
  }
  rememberPreview(input.root, found);
  return { ok: true, origin: found, stop };
}

/** Why no address came: a command the approval rules stopped, or the server's own last words. */
function serverFailureReason(output: string): string {
  const text = stripAnsi(output);
  const blocked = /requires explicit approval|circuit breaker|outside the project root/.exec(text);
  if (blocked) return `the start command was not run (${text.split('\n').find((line) => line.includes(blocked[0]))?.trim() ?? blocked[0]})`;
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/Command cancelled|left a background process/.test(line));
  const last = lines.slice(-2).join(' ').slice(0, 300);
  return last ? `the server did not print an address on localhost (${last})` : 'the server did not print an address on localhost in time';
}
