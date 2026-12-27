import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { codopticEnv } from '@/lib/agent/providers/keyPool';
import { processShared } from '@/lib/processShared';

/**
 * FreeRouter on this Mac. When its address is on this Mac and nothing answers there, Codoptic starts the person's own
 * free-router project, looks once a minute whether it still answers, and stops it when Codoptic closes (decided by the owner,
 * 27 December 2026). A FreeRouter somebody else started is used as it is and never stopped.
 */
export interface LocalFreeRouter {
  host: string;
  port: number;
  folder: string;
}

const CHECK_EVERY_MS = 60_000;
/** Starts in a row that ended at once, after which it is left alone until Codoptic restarts. */
const MAX_FAILED_STARTS = 3;
const QUICK_END_MS = 20_000;

const kept = processShared('localFreeRouter', () => ({ child: null as ChildProcess | null, timer: null as NodeJS.Timeout | null, failed: 0, hooked: false }));

/** The address and the project folder, or null when FreeRouter is not to be started here. */
export function localFreeRouter(env: Record<string, string | undefined> = codopticEnv()): LocalFreeRouter | null {
  const folder = env.FREE_ROUTER_PROJECT_DIR?.trim();
  const base = env.FREE_ROUTER_BASE_URL?.trim();
  if (!folder || !base || !path.isAbsolute(folder)) return null;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || !url.port) return null;
  return { host: '127.0.0.1', port: Number(url.port), folder };
}

export function answers(host: string, port: number, timeoutMs = 1_500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const end = (value: boolean) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => end(false));
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
  });
}

/** Its own .env files hold its keys. What Codoptic loaded would win over them, so only the basics are passed on. */
export function childEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const basics = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'USER', 'SHELL'].flatMap((name) => (env[name] ? [[name, env[name]]] : [])));
  return { ...basics, NODE_ENV: 'production' } as NodeJS.ProcessEnv;
}

function start({ host, port, folder }: LocalFreeRouter): string | null {
  const next = path.join(folder, 'node_modules', 'next', 'dist', 'bin', 'next');
  if (!existsSync(next) || !existsSync(path.join(folder, '.next', 'BUILD_ID'))) return `${folder} is not built. Run npm install and npm run build there.`;
  const logs = process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  const log = openSync(path.join(logs, 'freerouter.log'), 'w', 0o600);
  const child = spawn(process.execPath, [next, 'start', '-H', host, '-p', String(port)], { cwd: folder, env: childEnvironment(), stdio: ['ignore', log, log] });
  closeSync(log);
  const startedAt = Date.now();
  kept.child = child;
  const ended = () => {
    if (kept.child !== child) return;
    kept.child = null;
    kept.failed = Date.now() - startedAt < QUICK_END_MS ? kept.failed + 1 : 0;
  };
  child.once('error', ended);
  child.once('exit', ended);
  return null;
}

/** Starts it if nothing answers. Says why when it cannot. */
export async function keepLocalFreeRouter(at: LocalFreeRouter | null = localFreeRouter()): Promise<string | null> {
  if (!at || kept.child || kept.failed >= MAX_FAILED_STARTS || (await answers(at.host, at.port)) || kept.child) return null;
  return start(at);
}

export function stopLocalFreeRouter(): void {
  if (kept.timer) clearInterval(kept.timer);
  kept.timer = null;
  const child = kept.child;
  kept.child = null;
  child?.kill('SIGTERM');
}

/** Called once when the server starts. */
export async function startLocalFreeRouter(): Promise<void> {
  if (!localFreeRouter()) return;
  if (!kept.hooked) {
    kept.hooked = true;
    process.once('exit', stopLocalFreeRouter);
  }
  const problem = await keepLocalFreeRouter();
  if (problem) console.error(`[freerouter] not started: ${problem}`);
  kept.timer ??= setInterval(() => void keepLocalFreeRouter().catch(() => undefined), CHECK_EVERY_MS);
  kept.timer.unref();
}
