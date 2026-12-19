import path from 'node:path';
import { LspClient } from './client';
import { ensureLanguageServers, readInstalled } from './install';
import { lspEnabled, lspInstallEnabled, resolveLaunch, specForFile, type LspServerSpec } from './servers';

/**
 * One language server per (project, language), started the first time a file of that language is edited or
 * asked about, stopped after ten idle minutes and when Codoptic exits.
 *
 * A server that fails to start is not retried for five minutes. A server missing from PATH and from Codoptic's own
 * folder is installed in the background (pinned, no install scripts); the edit that asked does not wait for it.
 */
const IDLE_MS = 10 * 60_000;
const RETRY_AFTER_MS = 5 * 60_000;
const MAX_SERVERS = 4;
const START_TIMEOUT_MS = 15_000;

export type ServerState =
  | { status: 'ready'; client: LspClient; spec: LspServerSpec }
  | { status: 'installing'; spec: LspServerSpec }
  | { status: 'unavailable'; spec: LspServerSpec; reason: string }
  | { status: 'off' };

interface Entry {
  client: LspClient;
  idle: NodeJS.Timeout;
}

const running = new Map<string, Entry>();
const starting = new Map<string, Promise<LspClient | null>>();
const failedAt = new Map<string, number>();
const announcements: string[] = [];
let installing = false;
let installAttempted = false;
let exitHookInstalled = false;

function keyOf(root: string, spec: LspServerSpec): string {
  return `${path.resolve(root)}\u0000${spec.id}`;
}

function touch(key: string, entry: Entry): void {
  clearTimeout(entry.idle);
  entry.idle = setTimeout(() => void stopKey(key), IDLE_MS);
  entry.idle.unref?.();
}

async function stopKey(key: string): Promise<void> {
  const entry = running.get(key);
  if (!entry) return;
  running.delete(key);
  clearTimeout(entry.idle);
  await entry.client.close();
}

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  // A synchronous kill of each group, because nothing async runs once the process is exiting.
  process.on('exit', () => {
    for (const entry of running.values()) {
      const pid = entry.client.pid;
      if (!pid) continue;
      try {
        process.kill(process.platform === 'win32' ? pid : -pid, 'SIGTERM');
      } catch {
        // Already gone.
      }
    }
  });
}

async function startServer(root: string, spec: LspServerSpec, key: string): Promise<LspClient | null> {
  const launch = await resolveLaunch(spec);
  if (!launch) return null;
  try {
    if (running.size >= MAX_SERVERS) {
      const oldest = running.keys().next().value;
      if (oldest) await stopKey(oldest);
    }
    const client = await LspClient.start({ command: launch.command, args: launch.args, cwd: root, initTimeoutMs: START_TIMEOUT_MS, initializationOptions: launch.initializationOptions });
    const entry: Entry = { client, idle: setTimeout(() => undefined, 0) };
    touch(key, entry);
    running.set(key, entry);
    installExitHook();
    return client;
  } catch {
    failedAt.set(key, Date.now());
    return null;
  }
}

function beginInstall(): void {
  if (installing || installAttempted) return;
  installing = true;
  installAttempted = true;
  void ensureLanguageServers()
    .then(async (result) => {
      announcements.push(result.message);
      if (result.ok) {
        // A server that failed before the install may work now.
        failedAt.clear();
        void readInstalled();
      }
    })
    .finally(() => {
      installing = false;
    });
}

/** The server for a file, started if it can be. Never throws, never waits on an install. */
export async function serverFor(root: string, file: string): Promise<ServerState> {
  if (!lspEnabled()) return { status: 'off' };
  const spec = specForFile(file);
  if (!spec) return { status: 'off' };
  const key = keyOf(root, spec);
  const live = running.get(key);
  if (live?.client.isAlive()) {
    touch(key, live);
    return { status: 'ready', client: live.client, spec };
  }
  if (live) running.delete(key);
  if (installing && !(await resolveLaunch(spec))) return { status: 'installing', spec };
  const failed = failedAt.get(key);
  if (failed && Date.now() - failed < RETRY_AFTER_MS) return { status: 'unavailable', spec, reason: 'the server failed to start recently' };
  let pending = starting.get(key);
  if (!pending) {
    pending = startServer(root, spec, key).finally(() => starting.delete(key));
    starting.set(key, pending);
  }
  const client = await pending;
  if (client) return { status: 'ready', client, spec };
  if (spec.npmBin && lspInstallEnabled() && !installAttempted) {
    beginInstall();
    return { status: 'installing', spec };
  }
  if (installing) return { status: 'installing', spec };
  return { status: 'unavailable', spec, reason: spec.npmBin ? 'it is not installed and installing is off or failed' : `${spec.command} is not on PATH` };
}

/** Messages the person should see once: what was installed, or that an install failed. */
export function takeLspAnnouncements(): string[] {
  return announcements.splice(0);
}

export async function stopAllLspServers(): Promise<void> {
  await Promise.all([...running.keys()].map((key) => stopKey(key)));
  failedAt.clear();
  announcements.length = 0;
  installAttempted = false;
}
